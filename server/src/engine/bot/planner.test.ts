import { describe, it, expect } from "bun:test";
import { CardType, PropertyColor as C } from "../../models/types.ts";
import { buildView } from "./view.ts";
import { cloneState, positionHash, toSimState } from "./sim.ts";
import { applyStep } from "./candidates.ts";
import { PlanTimeout, planTurn, type Plan } from "./planner.ts";
import { bank, card, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

const plan = (t: Table, options?: Parameters<typeof planTurn>[2]): Promise<Plan> =>
  planTurn(t.engine, buildView(t.state, t.me.id), options);
const fiveCards = () => [1, 1, 1, 1, 1].map(card.money);
const actionsOf = (p: Plan) =>
  p.steps.map((s) => (s.op === "action" ? s.payload.action : s.op));

describe("planTurn", () => {
  it("completes the third set rather than banking", async () => {
    const t = makeTable({ settings: { setsToWin: 3 } });
    giveSet(t.me, C.Brown);
    giveSet(t.me, C.LightBlue);
    giveSet(t.me, C.Green, 2);
    const green = card.prop(C.Green);
    t.me.hand = [card.money(5), green];
    const p = await plan(t);
    expect(p.steps[0]).toMatchObject({ op: "property", cardId: green.id });
  });

  it("never plays a Forced Deal that scores no better than doing nothing", async () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 1);
    giveSet(t.others[0]!, C.Red, 1);
    t.others[0]!.hand = fiveCards();
    t.me.hand = [card.action(CardType.ForceDeal), card.money(1)];
    expect(actionsOf(await plan(t))).not.toContain("forceDeal");
  });

  it("finds Sly Deal, House, Rent as one plan", async () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 2);
    giveSet(t.others[0]!, C.Red, 1);
    t.others[0]!.hand = fiveCards();
    bank(t.others[0]!, ...Array(10).fill(1)); // small bills, so a bigger rent is a bigger payment
    t.me.hand = [
      card.action(CardType.SlyDeal),
      card.action(CardType.House),
      card.rent(C.Red, C.Yellow),
    ];
    expect(actionsOf(await plan(t))).toEqual(["slyDeal", "house", "rentDual"]);
  });

  it("plays Double the Rent only with a rent card and a move left", async () => {
    const build = (cardsPlayed: number, withRent: boolean) => {
      const t = makeTable();
      giveSet(t.me, C.Red, 2);
      bank(t.others[0]!, 5, 5, 5);
      t.others[0]!.hand = fiveCards();
      t.me.hand = [card.action(CardType.DoubleTheRent), ...(withRent ? [card.rent(C.Red, C.Yellow)] : [])];
      t.state.turn!.cardsPlayed = cardsPlayed;
      return t;
    };
    expect(actionsOf(await plan(build(0, true)))).toEqual(["doubleTheRent", "rentDual"]);
    expect(actionsOf(await plan(build(2, true)))).not.toContain("doubleTheRent");
    expect(actionsOf(await plan(build(0, false)))).not.toContain("doubleTheRent");
  });

  it("with a Pass Go as its last card and one move, banks it", async () => {
    const t = makeTable();
    const passGo = card.action(CardType.PassGo);
    t.me.hand = [passGo];
    t.state.turn!.cardsPlayed = t.state.settings.movesPerTurn - 1;
    const p = await plan(t);
    expect(p.steps).toEqual([{ op: "bank", cardId: passGo.id }]);
  });

  it("with three cards and three moves plays all three but keeps a Just Say No", async () => {
    const all = makeTable();
    all.me.hand = [card.money(2), card.money(1), card.prop(C.Red)];
    expect((await plan(all)).steps).toHaveLength(3);

    const keep = makeTable();
    const jsn = card.action(CardType.JustSayNo);
    keep.me.hand = [jsn, card.money(2), card.money(1)];
    const p = await plan(keep);
    expect(JSON.stringify(p.steps)).not.toContain(jsn.id);
  });

  it("with eight cards and one move left banks a card", async () => {
    const t = makeTable();
    t.me.hand = [2, 2, 2, 2, 2, 2, 2, 1].map(card.money);
    t.state.turn!.cardsPlayed = t.state.settings.movesPerTurn - 1;
    expect((await plan(t)).steps[0]?.op).toBe("bank");
  });

  it("a plan never revisits a position, and odd settings do not break it", async () => {
    const t = makeTable({ settings: { wildcardFlipCountsAsMove: false } });
    giveSet(t.me, C.Red, 1);
    t.me.properties.push({ color: C.Yellow, cards: [card.wild([C.Red, C.Yellow])], house: null, hotel: null });
    t.me.hand = [card.money(1)];
    const p = await plan(t);
    const sim = toSimState(buildView(t.state, t.me.id));
    const seen = new Set([positionHash(sim, t.me.id)]);
    for (const step of p.steps) {
      applyStep(t.engine, sim, t.me.id, step);
      const h = positionHash(sim, t.me.id);
      expect(seen.has(h)).toBe(false);
      seen.add(h);
    }

    for (const settings of [
      { wildcardFlipCountsAsMove: true, movesPerTurn: 1, setsToWin: 1 },
      { maxHandSize: 999 },
    ]) {
      const u = makeTable({ settings });
      u.me.hand = [card.money(1), card.prop(C.Red)];
      await expect(plan(u)).resolves.toBeDefined();
    }
  });

  it("puts spare properties on the table once its sets are done and only the money goal is left", async () => {
    // Sets done, no use for another Red or Green: a property on the table can still pay a debt, one in hand cannot.
    const t = makeTable({ settings: { setsToWin: 2, moneyGoal: 30, allowDuplicateSets: false } });
    giveSet(t.me, C.Red);
    giveSet(t.me, C.Green);
    bank(t.me, 5);
    t.me.hand = [C.Red, C.Red, C.Green, C.Green, C.Red].map(card.prop);
    const p = await plan(t);
    expect(p.steps.filter((s) => s.op === "property").length).toBeGreaterThanOrEqual(1);
  });

  it("plays a held Rent card with a matching set instead of hoarding it", async () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 2);
    bank(t.others[0]!, 6);
    t.others[0]!.hand = fiveCards();
    t.me.hand = [card.rent(C.Red, C.Yellow)];
    expect((await plan(t)).steps[0]).toMatchObject({ op: "action", payload: { action: "rentDual" } });
  });

  it("returns the best so far after the soft limit and throws PlanTimeout after the hard limit", async () => {
    const make = () => {
      const t = makeTable();
      t.me.hand = [card.money(1), card.money(2), card.prop(C.Red)];
      return t;
    };
    let clock = 0;
    const slow = await plan(make(), { now: () => (clock += 200) });
    expect(slow.timedOut).toBe(true);

    clock = 0;
    await expect(plan(make(), { now: () => (clock += 500) })).rejects.toBeInstanceOf(PlanTimeout);
  });

  it("yields to the event loop while it works", async () => {
    const t = makeTable();
    t.me.hand = [card.money(1), card.money(2), card.prop(C.Red)];
    let clock = 0;
    let yields = 0;
    await plan(t, {
      now: () => (clock += 1),
      yieldFn: async () => {
        yields++;
      },
    });
    expect(yields).toBeGreaterThan(0);
  });
});
