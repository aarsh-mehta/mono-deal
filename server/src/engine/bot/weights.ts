/**
 * Every tunable number of the bot's judgement, in one place. Units: one point
 * is one million of cash in the bank. The arena (Task 13) tunes these; the
 * tests pin orderings ("a set one card away beats one two away"), not values.
 */
export const W = {
  /** A won position; larger than anything the rest can add up to. */
  win: 1000,

  // --- win progress ---
  /** A complete set counted toward `setsToWin`. */
  completeSet: 12,
  /** A complete set beyond what is needed (still earns rent). */
  extraComplete: 4,
  /** A partial set at 100%: scaled by how full it is and how many outs remain. */
  partialSet: 6,
  /** Partial sets beyond the ones still needed to win. */
  extraPartialFactor: 0.3,
  /** A property on the table is also cash-like cover for a debt, per million of face value. */
  tableAsset: 1,
  /** A wildcard waiting unassigned. */
  unassignedCard: 0.5,
  /** A house / hotel on a complete set (also earns rent). */
  houseValue: 3.5,
  hotelValue: 4.5,

  // --- money ---
  cash: 1,
  /** Bank value up to here counts in full; beyond it, only `cashExcess`. */
  cashCap: 10,
  cashExcess: 0.15,
  /** Per million toward `moneyGoal`; times the boost once the sets are done. */
  goalMoney: 0.5,
  goalSetsDoneBoost: 3,
  /** What the best rents on the table add on their own. */
  rentPower: 0.4,

  // --- hand ---
  /** A money, property or unknown card in hand, per million of face value. */
  handMoney: 0.9,
  /** A card the bot can play itself, held: strictly under its face value. */
  holdProactive: 0.9,
  /** A card with nothing to do (no matching set, no target), per face value. */
  deadFactor: 0.5,
  /** Extra worth of keeping Just Say No / an untargeted Deal Breaker. */
  jsnHold: 5,
  dealBreakerHold: 2,
  /** Per unseen-average card gained from a fresh five-card hand. */
  emptyHand: 0.6,

  // --- safety and opponents ---
  /** Complete sets exposed to a Deal Breaker, per set value. */
  exposed: 2,
  /** Per million of an opponent's best rent the bank does not cover. */
  rentRisk: 0.3,
  /** How much opponents' table progress counts against the bot. */
  opponent: 0.5,
  /** Extra weight on the opponent who is closest to winning. */
  leader: 1.5,
} as const;
