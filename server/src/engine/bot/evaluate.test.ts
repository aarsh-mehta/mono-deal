import { describe, it, expect } from "bun:test";
import {
  CardType,
  GamePhase,
  PropertyColor as C,
  rentFor,
  type GameSettings,
} from "../../models/types.ts";
import { buildView } from "./view.ts";
import {
  evaluate,
  handCardValue,
  makeEvalContext,
} from "./evaluate.ts";
import { W } from "./weights.ts";
import { bank, card, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

function score({ state, me }: Table): number {
  return evaluate(state, me.id, makeEvalContext(buildView(state, me.id)));
}

/** A table, built by `setup`, scored for its first player. */
function scored(
  settings: Partial<GameSettings>,
  setup: (t: Table) => void,
  players = 2,
): number {
  const t = makeTable({ players, settings });
  setup(t);
  return score(t);
}

describe("evaluate", () => {
  it("a won position beats everything and a lost one loses to everything", () => {
    const rich = scored({ setsToWin: 3 }, ({ me }) => {
      giveSet(me, C.Red);
      giveSet(me, C.Green);
      bank(me, 10, 10);
    });
    const won = scored({}, ({ state, me }) => {
      state.phase = GamePhase.Finished;
      state.winner = me.id;
    });
    const lost = scored({}, ({ state, others }) => {
      state.phase = GamePhase.Finished;
      state.winner = others[0]!.id;
    });
    const empty = scored({}, () => {});
    expect(won).toBeGreaterThan(rich);
    expect(lost).toBeLessThan(empty);
  });

  it("a set one card from complete scores above one two cards away", () => {
    const oneAway = scored({ setsToWin: 3 }, ({ me }) => giveSet(me, C.LightBlue, 2));
    const twoAway = scored({ setsToWin: 3 }, ({ me }) => giveSet(me, C.LightBlue, 1));
    expect(oneAway).toBeGreaterThan(twoAway);
  });

  it("with a money goal and the sets done, cash beats a property; with the cash done, the property beats cash", () => {
    const goal = { setsToWin: 1, moneyGoal: 30 };
    const base = scored(goal, ({ me }) => {
      giveSet(me, C.Red);
      bank(me, 10);
    });
    const moreCash = scored(goal, ({ me }) => {
      giveSet(me, C.Red);
      bank(me, 10, 5);
    });
    const moreProperty = scored(goal, ({ me }) => {
      giveSet(me, C.Red);
      giveSet(me, C.Brown, 1);
      bank(me, 10);
    });
    expect(moreCash - base).toBeGreaterThan(moreProperty - base);

    const cashDoneBase = scored(goal, ({ me }) => bank(me, 10, 10, 10));
    const cashDoneCash = scored(goal, ({ me }) => bank(me, 10, 10, 10, 5));
    const cashDoneProperty = scored(goal, ({ me }) => {
      bank(me, 10, 10, 10);
      giveSet(me, C.Brown, 1);
    });
    expect(cashDoneProperty - cashDoneBase).toBeGreaterThan(
      cashDoneCash - cashDoneBase,
    );
  });

  it("holding a matching rent card scores above holding a non-matching one", () => {
    const matching = scored({}, ({ me }) => {
      giveSet(me, C.Red, 2);
      me.hand = [card.rent(C.Red, C.Yellow)];
    });
    const dead = scored({}, ({ me }) => {
      giveSet(me, C.Red, 2);
      me.hand = [card.rent(C.Brown, C.LightBlue)];
    });
    expect(matching).toBeGreaterThan(dead);
  });

  it("ending with an empty hand scores above one card in hand, and the bonus is gone at drawCardsPerTurn 5", () => {
    const withCard = scored({}, ({ me }) => (me.hand = [card.money(1)]));
    const empty = scored({}, () => {});
    expect(empty).toBeGreaterThan(withCard);

    const t = makeTable({ settings: { drawCardsPerTurn: 5 } });
    const m1 = card.money(1);
    const emptyScore = score(t);
    t.me.hand = [m1];
    const ctx = makeEvalContext(buildView(t.state, t.me.id));
    expect(emptyScore - score(t)).toBeCloseTo(-handCardValue(m1, t.state, t.me.id, ctx), 6);
  });

  it("proactive cards are worth no more in hand than their face value; Just Say No is worth more", () => {
    const t = makeTable({ players: 3 });
    giveSet(t.me, C.Red);
    const ctx = makeEvalContext(buildView(t.state, t.me.id));
    const value = (c: ReturnType<typeof card.action>) =>
      handCardValue(c, t.state, t.me.id, ctx);

    for (const c of [
      card.action(CardType.DebtCollector),
      card.action(CardType.Birthday),
      card.action(CardType.House),
      card.rent(C.Red, C.Yellow),
    ]) {
      expect(value(c)).toBeLessThanOrEqual(c.value);
    }
    const jsn = card.action(CardType.JustSayNo);
    expect(value(jsn)).toBeGreaterThan(jsn.value);

    const breaker = card.action(CardType.DealBreaker);
    expect(value(breaker)).toBeGreaterThan(breaker.value); // nobody has a complete set
    giveSet(t.others[0]!, C.Green);
    const ctx2 = makeEvalContext(buildView(t.state, t.me.id));
    expect(handCardValue(breaker, t.state, t.me.id, ctx2)).toBeLessThanOrEqual(
      breaker.value,
    );
  });

  it("cash is worth more against an opponent who can charge big rent", () => {
    const fiveCards = () => [1, 1, 1, 1, 1].map(card.money);
    const gain = (opponentSet: boolean) => {
      const without = scored({}, ({ others }) => {
        others[0]!.hand = fiveCards();
        if (opponentSet) giveSet(others[0]!, C.DarkBlue);
      });
      const withCash = scored({}, ({ me, others }) => {
        others[0]!.hand = fiveCards();
        if (opponentSet) giveSet(others[0]!, C.DarkBlue);
        bank(me, 8);
      });
      return withCash - without;
    };
    expect(gain(true)).toBeGreaterThan(gain(false));
  });

  it("an opponent two sets from winning lowers the score more than one set away", () => {
    const oneSet = scored({ setsToWin: 3 }, ({ others }) => giveSet(others[0]!, C.Red));
    const twoSets = scored({ setsToWin: 3 }, ({ others }) => {
      giveSet(others[0]!, C.Red);
      giveSet(others[0]!, C.Green);
    });
    const none = scored({ setsToWin: 3 }, () => {});
    expect(none - twoSets).toBeGreaterThan((none - oneSet) * 2);
  });

  it("a placeholder in hand is worth the average unseen value", () => {
    const t = makeTable();
    const ctx = makeEvalContext(buildView(t.state, t.me.id));
    const ph = { id: "hidden_x", type: CardType.Money, value: 0 };
    expect(handCardValue(ph, t.state, t.me.id, ctx)).toBeCloseTo(
      ctx.avgUnseenValue * W.handMoney,
      6,
    );
  });
});

describe("rentFor", () => {
  it("counts cards of the colour and adds buildings only on a complete set", () => {
    const t = makeTable();
    giveSet(t.me, C.Red, 2);
    expect(rentFor(t.me, C.Red)).toBe(3);
    expect(rentFor(t.me, C.Green)).toBe(0);
    t.me.properties[0]!.cards.push(card.prop(C.Red));
    t.me.properties[0]!.house = card.action(CardType.House);
    expect(rentFor(t.me, C.Red)).toBe(6 + 3);
  });
});
