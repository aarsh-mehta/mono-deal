import { describe, it, expect } from "bun:test";
import { CardType, PropertyColor as C, tableValue } from "../../models/types.ts";
import { buildView } from "./view.ts";
import { makeEvalContext } from "./evaluate.ts";
import { choosePayment, estimatePayment, payOnCopy } from "./payments.ts";
import { bank, card, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

function pay(t: Table, amount: number): string[] {
  const ctx = makeEvalContext(buildView(t.state, t.me.id));
  return choosePayment(t.engine, t.state, t.me.id, t.others[0]!.id, amount, ctx);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

describe("choosePayment", () => {
  it("pays exactly 5M from a 5M and a 4M bank", () => {
    const t = makeTable();
    const [five] = bank(t.me, 5, 4);
    expect(pay(t, 5)).toEqual([five!.id]);
  });

  it("owing 4M with a 5M bill and a 4M Dark Blue gives the bill", () => {
    const t = makeTable();
    const [bill] = bank(t.me, 5);
    giveSet(t.me, C.DarkBlue, 1);
    expect(pay(t, 4)).toEqual([bill!.id]);
  });

  it("does not hand over the card that completes the creditor's set when cash covers", () => {
    const t = makeTable({ settings: { setsToWin: 3 } });
    giveSet(t.others[0]!, C.LightBlue, 2);
    const lightBlue = giveSet(t.me, C.LightBlue, 1)[0]!;
    const [bill] = bank(t.me, 3);
    const ids = pay(t, 1);
    expect(ids).toEqual([bill!.id]);
    expect(ids).not.toContain(lightBlue.id);
  });

  it("avoids a payment that would give the creditor the win", () => {
    const t = makeTable({ settings: { setsToWin: 1 } });
    giveSet(t.others[0]!, C.LightBlue, 2);
    giveSet(t.me, C.LightBlue, 1);
    const [bill] = bank(t.me, 3);
    expect(pay(t, 1)).toEqual([bill!.id]);
  });

  it("gives everything when it cannot cover", () => {
    const t = makeTable();
    const cash = bank(t.me, 2, 3);
    const prop = giveSet(t.me, C.Brown, 1);
    const ids = pay(t, 20);
    expect(new Set(ids)).toEqual(new Set([...cash, ...prop].map((c) => c.id)));
  });

  it("twenty-five assets from four decks solve in under 10 ms", () => {
    const t = makeTable({ settings: { deckCount: 4 } });
    bank(t.me, ...[1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5, 5, 10, 1, 2, 3, 4, 5, 1]);
    pay(t, 7); // warm up
    const start = performance.now();
    const ids = pay(t, 17);
    expect(performance.now() - start).toBeLessThan(10);
    const paid = t.me.bank.filter((c) => ids.includes(c.id));
    expect(paid.reduce((n, c) => n + c.value, 0)).toBeGreaterThanOrEqual(17);
  });

  it("every answer is accepted by the engine and is a minimal cover", () => {
    const rng = mulberry32(11);
    const colors = [C.Brown, C.LightBlue, C.Pink, C.Red, C.Green, C.DarkBlue];
    for (let n = 0; n < 200; n++) {
      const t = makeTable({ players: 3 });
      const bills = Array.from({ length: Math.floor(rng() * 8) }, () => [1, 2, 3, 4, 5, 10][Math.floor(rng() * 6)]!);
      bank(t.me, ...bills);
      for (let s = 0; s < Math.floor(rng() * 4); s++) {
        const color = colors[Math.floor(rng() * colors.length)]!;
        const cards = giveSet(t.me, color, 1 + Math.floor(rng() * 3));
        if (cards.length >= 2 && rng() < 0.3) {
          t.me.properties[t.me.properties.length - 1]!.house = card.action(CardType.House);
        }
      }
      const amount = 1 + Math.floor(rng() * 12);
      const ids = pay(t, amount);

      expect(() => payOnCopy(t.engine, t.state, t.me.id, t.others[0]!.id, ids, amount)).not.toThrow();
      const all = [
        ...t.me.bank,
        ...t.me.properties.flatMap((s) => [...s.cards, ...(s.house ? [s.house] : []), ...(s.hotel ? [s.hotel] : [])]),
      ];
      const paid = all.filter((c) => ids.includes(c.id));
      const sum = paid.reduce((x, c) => x + c.value, 0);
      if (tableValue(t.me) >= amount) {
        expect(sum).toBeGreaterThanOrEqual(amount);
        for (const c of paid) expect(sum - c.value).toBeLessThan(amount);
      }
    }
  });
});

describe("estimatePayment (how the bot models an opponent paying)", () => {
  const estimate = (t: Table, amount: number) => estimatePayment(t.state, t.me.id, amount);

  it("pays exact change, then the smallest overpay, from the bank first", () => {
    const t = makeTable();
    const [five, four] = bank(t.me, 5, 4);
    giveSet(t.me, C.Brown, 1);
    expect(estimate(t, 5)).toEqual([five!.id]);
    expect(estimate(t, 3)).toEqual([four!.id]);
  });

  it("falls back to properties only when the bank cannot cover, cheapest incomplete first", () => {
    const t = makeTable();
    const [two] = bank(t.me, 2);
    const brown = giveSet(t.me, C.Brown, 1)[0]!;
    giveSet(t.me, C.DarkBlue, 1);
    const ids = estimate(t, 3);
    expect(new Set(ids)).toEqual(new Set([two!.id, brown.id]));
  });

  it("gives everything when it cannot cover", () => {
    const t = makeTable();
    const cash = bank(t.me, 1, 1);
    expect(new Set(estimate(t, 9))).toEqual(new Set(cash.map((c) => c.id)));
  });

  it("is always accepted by the engine, in under a millisecond a call", () => {
    const rng = mulberry32(5);
    const colors = [C.Brown, C.Pink, C.Red, C.Green];
    let spent = 0;
    for (let n = 0; n < 200; n++) {
      const t = makeTable({ players: 3 });
      bank(t.me, ...Array.from({ length: Math.floor(rng() * 8) }, () => [1, 2, 3, 4, 5, 10][Math.floor(rng() * 6)]!));
      for (let s = 0; s < Math.floor(rng() * 4); s++) giveSet(t.me, colors[Math.floor(rng() * colors.length)]!, 1 + Math.floor(rng() * 3));
      const amount = 1 + Math.floor(rng() * 12);
      const start = performance.now();
      const ids = estimate(t, amount);
      spent += performance.now() - start;
      expect(() => payOnCopy(t.engine, t.state, t.me.id, t.others[0]!.id, ids, amount)).not.toThrow();
    }
    expect(spent / 200).toBeLessThan(1);
  });
});
