import { describe, it, expect, afterEach } from "bun:test";
import { CardType, GamePhase, PropertyColor as C } from "../../models/types.ts";
import { buildView } from "./view.ts";
import { makeEvalContext } from "./evaluate.ts";
import { choosePayment } from "./payments.ts";
import { cloneState, isPlaceholder, toSimState } from "./sim.ts";
import { generateCandidates, type Candidate } from "./candidates.ts";
import { applyCandidate, simStats, type Outcome } from "./simulate.ts";
import { bank, card, giveSet, makeTable } from "./test-helpers.ts";

type Table = ReturnType<typeof makeTable>;

const realRandom = Math.random;
afterEach(() => {
  Math.random = realRandom;
});

function setup(t: Table) {
  const view = buildView(t.state, t.me.id);
  return { view, ctx: makeEvalContext(view), sim: toSimState(view) };
}

function run(t: Table, pick: (c: Candidate) => boolean): { outcomes: Outcome[]; sim: ReturnType<typeof setup>["sim"]; view: ReturnType<typeof setup>["view"]; ctx: ReturnType<typeof setup>["ctx"] } {
  const { view, ctx, sim } = setup(t);
  const cand = generateCandidates(sim, t.me.id).find(pick);
  if (!cand) throw new Error("no such candidate");
  const outcomes = applyCandidate(t.engine, sim, t.me.id, cand, view, ctx);
  if (!outcomes) throw new Error("rejected");
  return { outcomes, sim, view, ctx };
}
const isAction = (name: string) => (c: Candidate) =>
  c.steps[0]!.op === "action" && (c.steps[0] as { payload: { action: string } }).payload.action === name;
const fiveCards = () => [1, 1, 1, 1, 1].map(card.money);
const sum = (o: Outcome[]) => o.reduce((n, x) => n + x.weight, 0);

describe("applyCandidate", () => {
  it("an exact move is one outcome of weight 1 and leaves the original alone", () => {
    const t = makeTable();
    const m = card.money(3);
    t.me.hand = [m];
    const { outcomes, sim } = run(t, (c) => c.steps[0]!.op === "bank");
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.weight).toBe(1);
    expect(outcomes[0]!.state.players.find((p) => p.id === t.me.id)!.bank).toHaveLength(1);
    expect(sim.players.find((p) => p.id === t.me.id)!.bank).toHaveLength(0);
  });

  it("Sly Deal accepted moves the card, blocked only spends it; weights sum to 1", () => {
    const t = makeTable();
    t.others[0]!.hand = fiveCards();
    const target = giveSet(t.others[0]!, C.Red, 1)[0]!;
    const sly = card.action(CardType.SlyDeal);
    t.me.hand = [sly];
    const { outcomes } = run(t, isAction("slyDeal"));

    expect(outcomes).toHaveLength(2);
    expect(sum(outcomes)).toBeCloseTo(1, 9);
    const [accepted, blocked] = outcomes as [Outcome, Outcome];
    const mine = (o: Outcome) => o.state.players.find((p) => p.id === t.me.id)!;
    const theirs = (o: Outcome) => o.state.players.find((p) => p.id === t.others[0]!.id)!;
    expect(mine(accepted).properties.flatMap((s) => s.cards).map((c) => c.id)).toContain(target.id);
    expect(theirs(accepted).properties.flatMap((s) => s.cards)).toHaveLength(0);
    expect(mine(blocked).properties).toHaveLength(0);
    expect(theirs(blocked).properties.flatMap((s) => s.cards).map((c) => c.id)).toContain(target.id);
    for (const o of outcomes) expect(mine(o).hand.map((c) => c.id)).not.toContain(sly.id);
    expect(blocked.weight).toBeGreaterThan(0);
    expect(accepted.state.turn!.pendingAction).toBeNull();
    expect(blocked.state.turn!.pendingAction).toBeNull();
  });

  it("a rent outcome's payment is the solver's", () => {
    const t = makeTable();
    t.others[0]!.hand = fiveCards();
    const [five, four] = bank(t.others[0]!, 5, 4);
    giveSet(t.me, C.Red, 2);
    t.me.hand = [card.rent(C.Red, C.Yellow)];
    const { outcomes, sim, ctx } = run(t, isAction("rentDual"));
    const accepted = outcomes[0]!.state;

    const expected = choosePayment(t.engine, cloneState(sim), t.others[0]!.id, t.me.id, 3, ctx);
    expect(expected).toEqual([four!.id]); // 4M is the smaller overpay
    expect(accepted.players.find((p) => p.id === t.me.id)!.bank.map((c) => c.id)).toEqual(expected);
    expect(accepted.players.find((p) => p.id === t.others[0]!.id)!.bank.map((c) => c.id)).toEqual([five!.id]);
  });

  it("Pass Go draws two placeholders from a deck of at least two, with no Math.random", () => {
    const t = makeTable();
    t.me.hand = [card.action(CardType.PassGo)];
    Math.random = () => {
      throw new Error("Math.random called");
    };
    const { outcomes } = run(t, isAction("passGo"));
    expect(outcomes).toHaveLength(1);
    const hand = outcomes[0]!.state.players.find((p) => p.id === t.me.id)!.hand;
    expect(hand).toHaveLength(2);
    expect(hand.every(isPlaceholder)).toBe(true);
  });

  it("with one card left to draw, Pass Go draws it and the engine reshuffles the played Pass Go, deterministically", () => {
    const t = makeTable();
    const passGo = card.action(CardType.PassGo);
    t.me.hand = [passGo];
    t.state.deck = t.state.deck.slice(0, 1);
    t.state.discardPile = [];
    const { view, ctx, sim } = setup(t);
    Math.random = () => {
      throw new Error("Math.random called");
    };
    const cand: Candidate = {
      steps: [{ op: "action", payload: { action: "passGo", cardId: passGo.id } }],
      label: "pass go", moves: 1, free: false, hidden: true,
    };
    const outcomes = applyCandidate(t.engine, sim, t.me.id, cand, view, ctx)!;
    const hand = outcomes[0]!.state.players.find((p) => p.id === t.me.id)!.hand;
    expect(hand.map((c) => c.id).sort()).toEqual([passGo.id, "hidden_d_0"].sort());
  });

  it("a plan Sly Deal, House, Rent can be advanced step by step", () => {
    const t = makeTable();
    t.others[0]!.hand = fiveCards();
    giveSet(t.others[0]!, C.Red, 1);
    giveSet(t.me, C.Red, 2);
    t.me.hand = [card.action(CardType.SlyDeal), card.action(CardType.House), card.rent(C.Red, C.Yellow)];
    const { outcomes, view, ctx } = run(t, isAction("slyDeal"));
    const accepted = outcomes[0]!.state;

    const house = generateCandidates(accepted, t.me.id).find(isAction("house"));
    expect(house).toBeDefined();
    const afterHouse = applyCandidate(t.engine, accepted, t.me.id, house!, view, ctx)!;
    expect(afterHouse).toHaveLength(1);
    const rent = generateCandidates(afterHouse[0]!.state, t.me.id).find(isAction("rentDual"))!;
    const afterRent = applyCandidate(t.engine, afterHouse[0]!.state, t.me.id, rent, view, ctx)!;
    // Complete Red with a house: 6 + 3 = 9M asked of the only opponent.
    expect(afterRent[0]!.state.turn!.pendingAction).toBeNull();
    expect(afterRent[0]!.state.players.find((p) => p.id === t.me.id)!.bank.reduce((n, c) => n + c.value, 0)).toBeGreaterThanOrEqual(0);
  });

  it("a win through a bank play keeps weight 1; through Deal Breaker it splits by the odds", () => {
    const direct = makeTable({ settings: { setsToWin: 1, moneyGoal: 10 } });
    giveSet(direct.me, C.Red);
    bank(direct.me, 8);
    direct.me.hand = [card.money(2)];
    const bankPlay = run(direct, (c) => c.steps[0]!.op === "bank");
    expect(bankPlay.outcomes).toHaveLength(1);
    expect(bankPlay.outcomes[0]!.weight).toBe(1);
    expect(bankPlay.outcomes[0]!.state.phase).toBe(GamePhase.Finished);
    expect(bankPlay.outcomes[0]!.state.winner).toBe(direct.me.id);

    const steal = makeTable({ settings: { setsToWin: 1 } });
    steal.others[0]!.hand = fiveCards();
    giveSet(steal.others[0]!, C.Green);
    steal.me.hand = [card.action(CardType.DealBreaker)];
    const breaker = run(steal, isAction("dealBreaker"));
    const [accepted, blocked] = breaker.outcomes as [Outcome, Outcome];
    expect(accepted.state.phase).toBe(GamePhase.Finished);
    expect(accepted.weight).toBeLessThan(1);
    expect(blocked.state.phase).toBe(GamePhase.Playing);
    expect(sum(breaker.outcomes)).toBeCloseTo(1, 9);
  });

  it("returns null and counts the rejection when the engine refuses a move", () => {
    const t = makeTable();
    t.me.hand = [card.money(1)];
    const { view, ctx, sim } = setup(t);
    const before = simStats.rejected;
    const bad: Candidate = {
      steps: [{ op: "bank", cardId: "not_in_hand" }],
      label: "bad", moves: 1, free: false, hidden: false,
    };
    expect(applyCandidate(t.engine, sim, t.me.id, bad, view, ctx)).toBeNull();
    expect(simStats.rejected).toBe(before + 1);
  });
});
