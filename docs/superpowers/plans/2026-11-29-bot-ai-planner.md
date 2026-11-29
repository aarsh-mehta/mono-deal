# Bot AI Planner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the bots' fixed priority list with a planner that scores positions, so bots play like a sensible human (no pointless Forced Deals, exact payments, Just Say No kept, wildcards moved to raise rent, fresh hand after playing everything), with the old bot kept as a fallback and an arena opponent.

**Architecture:** `BotPlayer` (`server/src/engine/bot.ts`) becomes a facade over a `BotStrategy`: `LegacyBot` (the current code, frozen) or `PlannerBot`. The planner builds a *view* of only what a seat can see, copies it into an engine-compatible *sim state* with placeholder cards for hidden hands and the deck, generates candidate moves, advances them on copies with the real `GameEngine`, scores positions with an evaluation function, and plays the best plan. Everything else (payments, Just Say No, wildcard colour, discards) uses the same evaluation.

**Tech Stack:** Bun, TypeScript, `bun:test`, the existing `GameEngine`, `createBotDriver`, `scripts/fly-deploy.mjs`.

**Spec:** `docs/superpowers/specs/2026-11-29-bot-ai-planner-design.md` (read it first; this plan only records decisions the spec leaves to file/signature level).

## Global Constraints

- Public API of `BotPlayer` stays: `playTurnAsync(state, botPlayerId, onStateChange?)`, sync `playTurn(state, botPlayerId)`, `respondToAction(state, botPlayerId)`; one method is added: `chooseWildcardColor`. `bot-driver.test.ts` calls sync `playTurn` for a human seat, so it keeps working (legacy).
- The `GameEngine` is the only source of rules. Set/rent/win rules come from `models/types.ts` (`isSetComplete`, `getSetRent`, `SET_SIZE`, `RENT_VALUES`, `bankTotal`) and the engine's `checkWin`; nothing is copied into the bot.
- Fairness: bot logic is entered only through `buildView`. It never reads an opponent's hand or the deck order. A test shuffles both and requires identical decisions.
- Deterministic: no `Math.random` in any decision (a test makes it throw). Ties break by a stable ordering; an optional seeded tie-break hook exists for tests.
- Budgets: one planning call p90 under **50 ms**, soft limit **150 ms** (play best plan so far), hard limit **400 ms** (throw `PlanTimeout`, fall back to legacy); a response (payment, Just Say No) under **10 ms**; the search yields to the event loop after about **10 ms** of work. Measured at 6 players, `deckCount` 4, hand 10+.
- `BOT_STRATEGY=legacy|planner`, default `planner` (set in Task 11). `botSpeed` pauses stay exactly as they are.
- Settings region for stress/arena: players 2 to 6, `deckCount` 1 to 4, `moneyGoal` 0, 15, 30 or 60, `setsToWin` 1 to 4, all boolean rules. Outside it (e.g. `moneyGoal` 150 with one deck) passing means no stall, no exception, a turn cap ends the game.
- Arena targets (a report, not an endless gate): 2 players, planner wins at least 65% of 400 games; 4 players (one planner, three legacy) at least 40%; zero stalls, zero exceptions. At most **three** tuning rounds, then stop and report.
- Commit by explicit path; never `git add -A`. Tests run from `server/`: `bun test src/engine/bot` (one file: `bun test src/engine/bot/<file>.test.ts`).

## Review Focus

1. **Nothing to play** (empty hand, or only a pending wildcard assignment): the turn ends, no throw. Test in Task 10.
2. **Everyone else left or is disconnected**: no candidate targets an absent player; the turn still ends. Tests in Tasks 6 and 10.
3. **Empty deck and a Pass Go** (the engine reshuffles the discard pile): unseen counts and the simulation stay consistent and deterministic. Tests in Tasks 2 and 7.
4. **Odd settings**: `wildcardFlipCountsAsMove` on, `movesPerTurn` 1, `maxHandSize` 999, `setsToWin` 1. Tests in Tasks 4, 6 and 8.
5. **A money goal nobody can reach** (150 with one deck): the game does not stall and the bot keeps playing sets. Test in Task 12.

## File Structure

All new code under `server/src/engine/bot/` (tests beside it):

| File | Responsibility |
| --- | --- |
| `types.ts` | `BotStrategy`, `BotStrategyName` |
| `legacy.ts` | the current bot, moved unchanged (`LegacyBot`) |
| `pacing.ts` | the `botSpeed` delay helper shared by both strategies |
| `view.ts` | `BotView`, `buildView`, `cardSignature`, unseen counts, Just Say No odds |
| `sim.ts` | placeholder cards, `toSimState`, `cloneState`, `positionHash` |
| `test-helpers.ts` | builders for hand-made game states in tests |
| `weights.ts` | every tunable number, in one place |
| `evaluate.ts` | `evaluate`, `handCardValue`, `makeEvalContext` |
| `discard.ts` | forced discards and end-of-turn scoring |
| `payments.ts` | `choosePayment`, `paymentCost` |
| `candidates.ts` | `Step`, `Candidate`, `generateCandidates` |
| `simulate.ts` | `applyCandidate` (exact moves, Pass Go, accepted/blocked branches) |
| `planner.ts` | `planTurn` (beam search, budgets, yielding) |
| `responses.ts` | `respondTo`, `pickWildcardColor` |
| `planner-bot.ts` | `PlannerBot` (plays plans, re-plans, guards, fallback, `DEBUG_BOT`) |
| `arena.ts` | `runArena` (self-play, new vs legacy) |

Modified: `bot.ts` (facade), `bot-driver.ts` (wildcard colour, `BotStrategy` type), `bot-driver.test.ts` (planner stress), `models/types.ts` (`rentFor`, `tableValue`), `game-engine.ts` (delegates to them), `deck.ts` (`cardSignature`, `deckSignatureCounts`), `scripts/fly-deploy.mjs`, `docs/DEPLOY.md`, `server/package.json`. New: `server/scripts/bot-arena.ts`.

---

### Task 1: Strategy seam and frozen legacy bot

**Files:**
- Create: `bot/types.ts`, `bot/legacy.ts`, `bot/pacing.ts`, `bot/strategy.test.ts`
- Modify: `bot.ts`, `bot-driver.ts` (~line 121 and the `bot` dep type), `bot-driver.test.ts`

**Interfaces:**
- Produces: `type BotStrategyName = "legacy" | "planner"`; `interface BotStrategy { playTurnAsync(state: GameState, botId: string, onStateChange?: () => void): Promise<void>; playTurn(state: GameState, botId: string): void; respondToAction(state: GameState, botId: string): void; chooseWildcardColor(state: GameState, botId: string, assignment: PendingWildcardAssignment): PropertyColor }`; `class LegacyBot implements BotStrategy`; `class BotPlayer implements BotStrategy` with `constructor(engine: GameEngine, options: { strategy?: BotStrategyName; impl?: BotStrategy } = {})`; `delayFor(playerCount: number, botSpeed): number` in `pacing.ts`.

- [ ] **Step 1: Write the failing tests** in `bot/strategy.test.ts` and `bot-driver.test.ts`:
  - `it("BotPlayer hands all four calls to its strategy")`: build `new BotPlayer(engine, { impl: fake })` where `fake` records calls; call each method; assert each reached `fake` with the same arguments, and `chooseWildcardColor` returns the fake's value.
  - `it("falls back to legacy for BOT_STRATEGY values it does not know")` (set `process.env.BOT_STRATEGY = "nope"`, restore after): `new BotPlayer(engine)` plays a turn without throwing.
  - in `bot-driver.test.ts`: `it("assigns the colour the bot chooses for a received wildcard")`: `tableGame(["bot","human"])`, give the bot a pending wildcard assignment with `availableColors` `[Red, Yellow]`, set `bot.chooseWildcardColor = () => PropertyColor.Yellow`, `settle`, assert the card now sits in a `yellow` set.
- [ ] **Step 2: Run** `bun test src/engine/bot-driver.test.ts src/engine/bot/strategy.test.ts`; expected FAIL (missing module / method).
- [ ] **Step 3: Move** the whole current `BotPlayer` body of `bot.ts` into `bot/legacy.ts` as `LegacyBot` (behaviour untouched; its delay helper becomes the shared `delayFor` in `bot/pacing.ts`); add `chooseWildcardColor` returning `assignment.availableColors[0]!`. Rewrite `bot.ts` as the facade: strategy = `options.impl ?? registry[name]`, `name = options.strategy ?? env BOT_STRATEGY ?? "legacy"` for now (an unknown value means `"legacy"`); a `registry: Record<BotStrategyName, (engine) => BotStrategy>` whose `planner` entry is `LegacyBot` until Task 10. Sync `playTurn` always uses a `LegacyBot`. In `bot-driver.ts` change the `bot` dependency type to `BotStrategy` and replace `assignment.availableColors[0]` with `botPlayer.chooseWildcardColor(game, bot.id, assignment)`.
- [ ] **Step 4: Run** `bun test src` from `server/`; expected: everything passes, including the two untouched stress tests.
- [ ] **Step 5: Commit** (`bot/*.ts`, `bot.ts`, `bot-driver.ts`, `bot-driver.test.ts`): `refactor: put the bot behind a strategy, freeze the old one as LegacyBot`.

---

### Task 2: View, simulation state and unseen-card odds

**Files:**
- Create: `bot/view.ts`, `bot/sim.ts`, `bot/test-helpers.ts`, `bot/view.test.ts`, `bot/sim.test.ts`
- Modify: `deck.ts`

**Interfaces:**
- Consumes: `GameState`, `Card`, `createDeck`.
- Produces (`deck.ts`): `cardSignature(card: Card): string` (`type|value|sorted colours`); `deckSignatureCounts(copies: number): Map<string, number>` (builds a deck without disturbing the id counter).
- Produces (`view.ts`): `interface OpponentView { id; name; connected: boolean; handCount: number; bank: Card[]; properties: PropertySet[] }`; `interface BotView { meId: string; hand: Card[]; bank: Card[]; properties: PropertySet[]; opponents: OpponentView[]; discardPile: Card[]; deckCount: number; settings: GameSettings; turn: { cardsPlayed: number; rentMultiplier: number; movesLeft: number } }`; `buildView(state: GameState, botId: string): BotView`; `unseenCounts(view): Map<string, number>` (full deck copies minus own hand, every bank and property table, houses, hotels, discard pile); `unseenTotal(view): number`; `averageUnseenValue(view): number`; `justSayNoOdds(view, targetId: string): number` (chance a target holding `handCount` unseen cards has at least one JSN: `1 - C(U-J,h)/C(U,h)`).
- Produces (`sim.ts`): `PLACEHOLDER_PREFIX = "hidden_"`; `isPlaceholder(card): boolean`; `toSimState(view: BotView): GameState` (opponent hands are `handCount` placeholders; the deck is `min(deckCount + discardPile.length, 12)` placeholders; `discardPile` empty; a current `turn` with `cardsPlayed`/`rentMultiplier` from the view; phase `Playing`); `cloneState(state: GameState): GameState` (copies players, tables, turn and pending action; **shares** the immutable card objects); `positionHash(state: GameState, meId: string): string` (same tables, hand and plays left give the same hash regardless of play order).
- Produces (`test-helpers.ts`): `makeTable(opts?: { players?: number; settings?: Partial<GameSettings> }): { engine: GameEngine; state: GameState; me: Player; others: Player[] }` (a started game; `me` has the turn; every hand, bank and table emptied; `turnTimer` 0); `card.money(v)`, `card.prop(color)`, `card.wild(colors)`, `card.action(type)` (unique ids, values from the real deck); `giveSet(player, color, count?)`; `bank(player, ...values)`.

- [ ] **Step 1: Write the failing tests.**
  - `view.test.ts`: `"carries no hidden card"` (`JSON.stringify(buildView(...))` contains none of the opponents' hand ids or deck ids, contains the bot's own hand ids; `opponents[0].handCount === 5`); `"is identical when opponent hands and the deck are shuffled"` (deep equal before/after); `"unseen counts remove own hand, banks, tables and discards"` (one deck: JSN starts at 3; hold one, an opponent banks one, discard one → unseen JSN `0`); `"four decks multiply"` (JSN 12 at the start); `"still adds up with an empty deck and a full discard pile"` (`deckCount` 0: unseen total equals full total minus visible); `"justSayNoOdds"`: 0 when no JSN unseen, 0 when `handCount` 0, exactly `0.5` for U=10, J=1, h=5, exactly `1` for U=10, J=1, h=10.
  - `sim.test.ts`: `"opponent hands are placeholders of the right length"`; `"deck is at most 12 placeholders and empty only when nothing is drawable"`; `"cloneState does not change the original"` (play a bank move on the clone with the engine; original untouched); `"positionHash ignores play order"` (bank A then B vs B then A, equal; a different card gives a different hash).
- [ ] **Step 2: Run** both files; expected FAIL.
- [ ] **Step 3: Implement** the interfaces above; `cardSignature` and `deckSignatureCounts` in `deck.ts` (save and restore the module id counter around `buildDeck()`); the view copies named public fields only (never spread the state).
- [ ] **Step 4: Run** both files and `bun test src/engine/deck.test.ts`; expected PASS.
- [ ] **Step 5: Commit** (`deck.ts`, `bot/view.ts`, `bot/sim.ts`, `bot/test-helpers.ts`, both tests): `feat: bot view of the game, simulation state and Just Say No odds`.

---

### Task 3: Evaluation

**Files:**
- Create: `bot/weights.ts`, `bot/evaluate.ts`, `bot/evaluate.test.ts`
- Modify: `models/types.ts` (add `rentFor(player: Pick<Player, "properties">, color: PropertyColor): number` and `tableValue(player: Pick<Player, "bank" | "properties">): number`, moved from `GameEngine.calculateRent` / `totalTableValue`), `game-engine.ts` (those two methods delegate; no behaviour change)

**Interfaces:**
- Consumes: `BotView`, `unseenCounts`, `isPlaceholder`.
- Produces: `interface EvalContext { unseen: Map<string, number>; unseenTotal: number; avgUnseenValue: number }`; `makeEvalContext(view: BotView): EvalContext`; `evaluate(state: GameState, meId: string, ctx: EvalContext): number` (higher is better for `meId`; reads only fields present in a sim state); `handCardValue(card: Card, state: GameState, meId: string, ctx: EvalContext): number`; `W` (the weights object) from `weights.ts`.

- [ ] **Step 1: Write the failing tests** (`evaluate.test.ts`, positions built with `makeTable`):
  - `"a won position beats everything and a lost one loses to everything"`.
  - `"a set one card from complete scores above one two cards away"`.
  - `"with moneyGoal 30 and the sets done, a 5M bank card adds more than a property; with the bank at the goal and sets missing, the property adds more"`.
  - `"holding a matching rent card scores above holding a non-matching one"`.
  - `"ending with an empty hand scores above one card in hand, and equal when drawCardsPerTurn is 5"`.
  - `"proactive cards are worth no more in hand than their face value; Just Say No is worth more"` (Debt Collector, Birthday, a matching Rent, a House with a complete set: `handCardValue(...) <= card.value`; Just Say No and a Deal Breaker with no target: `> card.value`).
  - `"cash that covers the leader's best rent scores above no cash"`; `"an opponent two sets from winning lowers the score more than one set away"`.
  - `"a placeholder in hand is worth the average unseen value"`.
  - `"engine rent still matches"`: for 20 seeded random tables `rentFor` equals what the engine puts in a pending rent action (run an existing engine rent test unchanged to prove the delegation).
- [ ] **Step 2: Run** `bun test src/engine/bot/evaluate.test.ts`; expected FAIL.
- [ ] **Step 3: Implement** the components named in the spec (win progress incl. distinct colours when duplicates are off and unseen outs for partial sets; money and money-goal distance; rent potential incl. held rent and Double the Rent; hand quality with the proactive-card invariant; empty-hand bonus `(5 - drawCardsPerTurn)` cards at `avgUnseenValue`; safety; opponents weighted toward the leader; a blockable win discounted is **not** here, it belongs to the simulation). All numbers live in `weights.ts` as named constants.
- [ ] **Step 4: Run** the new test and `bun test src/engine/game-engine.test.ts`; expected PASS.
- [ ] **Step 5: Commit** (`models/types.ts`, `game-engine.ts`, `bot/weights.ts`, `bot/evaluate.ts`, test): `feat: bot position evaluation`.

---

### Task 4: Hand limit and end-of-turn scoring

**Files:**
- Create: `bot/discard.ts`, `bot/discard.test.ts`

**Interfaces:**
- Consumes: `evaluate`, `handCardValue`, `cloneState`.
- Produces: `chooseDiscards(state: GameState, meId: string, ctx: EvalContext): string[]` (card ids, lowest `handCardValue` first, until the hand is within `maxHandSize`); `settleTurnEnd(state: GameState, meId: string, ctx: EvalContext): GameState` (a clone with those discards applied); `scoreTurnEnd(state: GameState, meId: string, ctx: EvalContext): number` (`evaluate` of the settled clone).

- [ ] **Step 1: Write the failing tests:** `"discards the least valuable card and keeps Just Say No and Deal Breaker"` (hand of 8, limit 7, one 1M money among higher cards → exactly that id); `"discards nothing at maxHandSize 999"`; `"ending the turn with eight cards scores below banking a 2M and ending with seven"` (compare `scoreTurnEnd` of both positions, limit 7); `"settleTurnEnd leaves the original hand alone"`.
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** `chooseDiscards` as repeated removal of the lowest `handCardValue` (ties by card id) and `settleTurnEnd` through `cloneState`.
- [ ] **Step 4: Run** the file; expected PASS.
- [ ] **Step 5: Commit**: `feat: bot hand-limit discards and end-of-turn scoring`.

---

### Task 5: Payment solver

**Files:**
- Create: `bot/payments.ts`, `bot/payments.test.ts`

**Interfaces:**
- Consumes: `evaluate`, `cloneState`, `GameEngine.respondPayWithCards`.
- Produces: `choosePayment(engine: GameEngine, state: GameState, payerId: string, creditorId: string, amount: number, ctx: EvalContext): string[]` (card ids on the payer's table: cover `amount`, or every asset when they cannot); `paymentCost(engine, state, payerId, creditorId, ids: string[], ctx): number` (payer's evaluation loss plus creditor's evaluation gain, from applying the payment on a clone **through the engine**: a synthetic pending action and `respondPayWithCards`).

- [ ] **Step 1: Write the failing tests:**
  - `"pays exactly 5M from a 5M and a 4M bank"` → `[the 5M id]`.
  - `"owing 4M with a 5M bill and a 4M Dark Blue gives the bill"`.
  - `"does not hand over the card that completes the creditor's set when cash covers"` (creditor holds 2 of 3 Light Blue; payer holds that third card worth 1M and a 3M bill; owes 2 → the bill).
  - `"gives everything when it cannot cover"`; `"a hotel is paid with its house and the engine banks nothing twice"` (result accepted by the engine).
  - `"twenty-five assets from four decks solve in under 10 ms"`.
  - `"every answer is accepted by the engine"` over 200 seeded random tables (call `respondPayWithCards` on a clone; must not throw; no card removable without dropping under `amount` unless it is the cheaper choice).
  - `"avoids a payment that gives the creditor the win when another exists"` (`setsToWin` 3, creditor at 2 sets plus a missing card the payer holds).
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** with identical bills grouped (count per `value`) and a bounded branch-and-bound over groups and individual properties/buildings, pruned by the best cost so far; the cost of a candidate is `paymentCost`. Order candidate assets cheapest-first so the first full cover is a good bound.
- [ ] **Step 4: Run** the file; expected PASS.
- [ ] **Step 5: Commit**: `feat: bot payment solver that counts what the creditor gains`.

---

### Task 6: Candidate generation

**Files:**
- Create: `bot/candidates.ts`, `bot/candidates.test.ts`

**Interfaces:**
- Consumes: `GameState` (sim state), `PlayActionPayload`, `BuildingDestination`.
- Produces: `type Step = { op: "bank"; cardId: string } | { op: "property"; cardId: string; color: PropertyColor | null; createNewSet?: boolean; groupWithUnassigned?: boolean } | { op: "action"; payload: PlayActionPayload } | { op: "rearrange"; cardId: string; toColor: PropertyColor; createNewSet?: boolean } | { op: "moveBuilding"; cardId: string; to: BuildingDestination }`; `interface Candidate { steps: Step[]; label: string; moves: number; free: boolean; hidden: boolean }` (`moves` = plays it uses; `free` = no play used; `hidden` = Pass Go or an interactive action); `generateCandidates(state: GameState, meId: string): Candidate[]`; `applyStep(engine: GameEngine, state: GameState, meId: string, step: Step): void` (calls the matching engine method).

- [ ] **Step 1: Write the failing tests:**
  - `"offers bank, each colour for a wildcard, property, and rent"` for a hand of Money1, Red property, Red/Yellow wildcard, Red/Yellow Rent.
  - `"Double the Rent appears only inside a compound with a rent card and enough moves"` (steps `[doubleTheRent, rentDual]`, `moves` 2; with one move left no Double candidate; with two Doubles and three moves a three-step compound).
  - `"identical cards count once"` (two Money 1 → one bank candidate); `"opponents with identical tables count once; different tables count twice"` (Sly Deal).
  - `"never targets a disconnected opponent, and with nobody connected only bank, property and Pass Go remain"`.
  - `"flips are free unless wildcardFlipCountsAsMove"` (`free` true/false, `moves` 0/1).
  - `"buildings"`: a House for each complete non-Railroad/Utility set, `moveBuilding` to another complete set and to the bank.
  - `"every candidate is accepted by the engine"` over 300 seeded random positions (apply each on a clone; zero rejections).
  - `"placeholders are never played"`.
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** well-formed generation only (no try/catch as a filter); dedup by `cardSignature` for cards and by a table signature for opponents; Forced Deal pairs only between non-complete sets.
- [ ] **Step 4: Run** the file; expected PASS.
- [ ] **Step 5: Commit**: `feat: bot candidate move generation`.

---

### Task 7: Simulation of candidates

**Files:**
- Create: `bot/simulate.ts`, `bot/simulate.test.ts`

**Interfaces:**
- Consumes: `Candidate`, `applyStep`, `choosePayment`, `justSayNoOdds`, `cloneState`.
- Produces: `interface Outcome { state: GameState; weight: number }`; `applyCandidate(engine: GameEngine, sim: GameState, meId: string, cand: Candidate, view: BotView, ctx: EvalContext): Outcome[] | null` (`null` when the engine rejects it; the rejection is counted in the exported `simStats.rejected`). Exact moves give one outcome of weight 1. Pass Go draws placeholders. An interactive action gives an **accepted** outcome (each connected target answers with `choosePayment`, or `respondAcceptAction` for deals) weighted `1 - p` and a **blocked** outcome (the card is spent, the pending action cleared by editing the copy's turn state) weighted `p`, with `p` the mean `justSayNoOdds` of its targets. A win reached only through an interactive action is discounted by exactly that weighting; a win reached by a property play, flip or bank is not.

- [ ] **Step 1: Write the failing tests:** `"weights sum to 1"`; `"Sly Deal accepted moves the card, blocked only spends it"`; `"a rent outcome's payment is the solver's"`; `"Pass Go draws two placeholders, one if only one is drawable, none at an empty deck and empty discard"` (review focus 3; no `Math.random` call: stub it to throw); `"a plan Sly Deal, House, Rent can be advanced step by step"` (accepted branch leaves the copy ready for the House); `"a win through a bank play keeps weight 1 and through Deal Breaker splits by the odds"`; `"the original state is untouched"`.
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** on `cloneState`; the engine's `playActionCard` creates the pending action and the copy is resolved immediately as above.
- [ ] **Step 4: Run** the file; expected PASS.
- [ ] **Step 5: Commit**: `feat: bot simulation of moves with accepted and blocked branches`.

---

### Task 8: Turn planner

**Files:**
- Create: `bot/planner.ts`, `bot/planner.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `interface Plan { steps: Step[]; score: number; reason: string; alternatives: { label: string; score: number }[]; timedOut: boolean }`; `class PlanTimeout extends Error`; `interface PlanOptions { now?: () => number; yieldFn?: () => Promise<void>; softMs?: number; hardMs?: number; beamWidth?: number; tieBreak?: (a: string, b: string) => number }` (defaults 150, 400, a small beam, label order); `planTurn(engine: GameEngine, view: BotView, options?: PlanOptions): Promise<Plan>`.

Algorithm: beam search over `generateCandidates`; each ply scores every outcome with `scoreTurnEnd` (so stopping after any prefix is a candidate) and keeps the best `beamWidth` positions by expected score, de-duplicated by `positionHash`, plus one reserved slot for the best line that empties the hand when `hand size <= moves left`; free candidates do not use a ply but never return to a hashed position; expected score = sum of weight times score; ending the turn is the empty plan. Check the clock between candidates; call `yieldFn` after about 10 ms of work; past `softMs` return the best so far with `timedOut: true`; past `hardMs` throw `PlanTimeout`.

- [ ] **Step 1: Write the failing tests:**
  - `"completes the third set rather than banking"`; `"never plays a Forced Deal that scores no better than doing nothing"` (Red for Red swap, habit 1).
  - `"finds Sly Deal, House, Rent as one plan"` (ops in order).
  - `"plays Double the Rent only with a rent card and a move left"`.
  - `"with a Pass Go as its last card and one move, banks it"`; `"with three cards and three moves plays all three but keeps a Just Say No"`.
  - `"with eight cards and one move left banks a card"` (limit 7).
  - `"a plan never revisits a position"` (two equal wildcard flips); `"works with wildcardFlipCountsAsMove, movesPerTurn 1 and setsToWin 1"` (review focus 4).
  - `"returns the best so far after the soft limit and throws PlanTimeout after the hard limit"` (injected `now`); `"yields to the event loop"` (`yieldFn` called at least once when the injected clock advances 10 ms).
  - `"a held Rent card with a matching set is played, not hoarded"`.
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** `planTurn` per the algorithm above; `reason` is a one-line text from the best plan's first step and score delta.
- [ ] **Step 4: Run** the file; expected PASS.
- [ ] **Step 5: Commit**: `feat: bot turn planner`.

---

### Task 9: Responses

**Files:**
- Create: `bot/responses.ts`, `bot/responses.test.ts`

**Interfaces:**
- Consumes: `buildView`, `toSimState`, `choosePayment`, `paymentCost`, `evaluate`.
- Produces: `respondTo(engine: GameEngine, state: GameState, botId: string): void` (same entry rules as the legacy `respondToAction`: no-op when not a target, already answered, or not a chain participant; pays, answers with Just Say No, or accepts); `pickWildcardColor(engine, state, botId, assignment: PendingWildcardAssignment): PropertyColor` (best evaluation after `assignReceivedWildcard` on a clone; ties take the first colour).

Rule: say no when the loss from accepting (the solver's real `paymentCost` for a payment, the evaluation drop for Sly Deal / Forced Deal / Deal Breaker) exceeds `handCardValue` of the Just Say No card; always say no when accepting hands the opponent the win (their `checkWin` on a clone); the chain role comes from `action.sourcePlayerId === botId` (the legacy `getBotId` bug does not carry over); no randomness.

- [ ] **Step 1: Write the failing tests:** `"answers a Deal Breaker on its winning set with Just Say No"`; `"never uses Just Say No on a 1M rent"`; `"a 6M rent against a table worth 1M is not worth the card"`; `"a payment that would give the creditor the win is always answered"`; `"as the source of a chain it counters; as the target it does not use the source's rule"`; `"pays exactly 5M from 5M and 4M"` (habit 2, through `respondTo`); `"hands over no more property than needed"`; `"a received wildcard takes the colour of the nearly complete set"`; `"does nothing when it is not a target or already answered"`.
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** per the rule above.
- [ ] **Step 4: Run** the file; expected PASS.
- [ ] **Step 5: Commit**: `feat: bot answers, Just Say No and wildcard colour by value`.

---

### Task 10: Planner strategy

**Files:**
- Create: `bot/planner-bot.ts`, `bot/planner-bot.test.ts`
- Modify: `bot.ts` (registry `planner` → `PlannerBot`)

**Interfaces:**
- Produces: `class PlannerBot implements BotStrategy` (`constructor(engine: GameEngine, deps?: { plan?: typeof planTurn; legacy?: LegacyBot })`); constants `MAX_FREE_MOVES_PER_TURN = 4`.

Behaviour of `playTurnAsync`: loop `buildView` → `plan` → play steps one at a time with `applyStep`, using `delayFor` pauses exactly as the legacy bot does; stop playing the plan and re-plan after any step that is `hidden`, any engine rejection, or any change from what the plan expected (a pending action or wildcard assignment appears: return and let the driver re-enter); a free step is refused (and the turn goes on without it) when it would exceed the cap or return to a position already reached this turn; then `chooseDiscards` and `endTurn`. A thrown error or `PlanTimeout` hands the rest of the turn to `LegacyBot`. `respondToAction` uses `respondTo` and falls back to legacy on error; `chooseWildcardColor` uses `pickWildcardColor`; sync `playTurn` uses legacy. With `DEBUG_BOT=1` each decision logs one `console.log` line: bot name, the chosen label, its score and the three best alternatives.

- [ ] **Step 1: Write the failing tests:** `"plays a turn on a real engine and ends it"`; `"after a Pass Go it plans again with the real drawn cards"` (spy on `plan`, at least two calls); `"an empty hand ends the turn without throwing"` and `"returns at once during a pending wildcard assignment"` (review focus 1); `"with every other player disconnected the turn still ends"` (review focus 2); `"refuses a free move that returns to a position already reached"` (stub `plan` to flip a wildcard A to B then B to A; the turn ends with one flip); `"stops after the free-move cap"`; `"falls back to legacy when planning throws or times out and the turn still ends"`; `"same seeded game twice gives identical move logs"`; `"DEBUG_BOT=1 logs one line per decision"`.
- [ ] **Step 2: Run** the file; expected FAIL.
- [ ] **Step 3: Implement** per the behaviour above; switch the `planner` registry entry in `bot.ts`.
- [ ] **Step 4: Run** `bun test src`; expected everything PASS (the default is still `legacy`).
- [ ] **Step 5: Commit**: `feat: planner bot strategy with re-planning, guards and fallback`.

---

### Task 11: Turn it on, plus the habit tests

**Files:**
- Create: `bot/habits.test.ts`
- Modify: `bot.ts` (default `planner`), `scripts/fly-deploy.mjs` (`machineConfig().env` gains `BOT_STRATEGY: process.env.BOT_STRATEGY ?? "planner"`), `docs/DEPLOY.md` (one line under "Optional server settings": `BOT_STRATEGY=legacy` at deploy time rolls bots back)

- [ ] **Step 1: Write the habit tests** in `habits.test.ts` against `new BotPlayer(engine, { strategy: process.env.HABITS_STRATEGY ?? "planner" })` with hand-built tables:
  - habit 1: my Red set 1 of 3, an opponent's Red 1 of 3, hand `[Forced Deal, Money 1]` → across the whole turn (record `pendingAction?.type` in `onStateChange`) no `forceDeal` is ever pending.
  - habit 2: bank `[5M, 4M]`, a rent of 5 → the creditor received exactly the 5M and the 4M is still in the payer's bank.
  - habit 3: hand `[Just Say No, Money 2, Money 1]` with three moves → Just Say No is still in hand and not in the bank at the end.
  - habit 4: Light Blue 2 of 3 on the table, a Light Blue/Brown wildcard alone as Brown, hand `[Rent Light Blue/Brown]` → after the turn the wildcard sits in the Light Blue set and the rent played was 3.
  - fresh hand: hand `[Money 2, Money 1, Red property]`, three moves → hand empty at the end.
  - settings: with `moneyGoal` 30, sets done and a 10M bank, the bot banks its money cards.
- [ ] **Step 2: Run** `HABITS_STRATEGY=legacy bun test src/engine/bot/habits.test.ts`; expected: the four habit tests FAIL (that proves they catch the old behaviour). Then run it without the variable; expected PASS, and if any fail, fix the planner or `weights.ts` first, never the test.
- [ ] **Step 3: Implement** the default flip in `bot.ts` and the deploy script/docs change.
- [ ] **Step 4: Run** `bun test src` and `node --check scripts/fly-deploy.mjs`; expected PASS.
- [ ] **Step 5: Commit**: `feat: bots use the planner by default; BOT_STRATEGY rolls back`.

---

### Task 12: Fairness, stress and timing

**Files:**
- Create: `bot/fairness.test.ts`, `bot/timing.test.ts`
- Modify: `bot-driver.test.ts` (parametrise `setupGame` and `tableGame` by `strategy`; new `describe("planner stress")`)

- [ ] **Step 1: Write the failing tests:**
  - `fairness.test.ts`: `"same plan when opponent hands and the deck are shuffled or replaced"` over 30 seeded mid-game positions (`planTurn` steps and score equal; `respondTo` payments equal); `"decisions never call Math.random"` (`Math.random` replaced by a function that throws during `planTurn` and `respondTo`).
  - `timing.test.ts`: 6 players, `deckCount` 4, a hand of 10: 20 `planTurn` calls with p90 under 50 ms and no `PlanTimeout`; `respondTo` p90 under 10 ms. Thresholds multiplied by `Number(process.env.BOT_TIMING_FACTOR ?? 1)`.
  - `bot-driver.test.ts`: `"planner stress"` plays 40 seeded games across the settings region (all-bot seats, `botSpeed` instant, cap 400 driver iterations each) and asserts every game ends or hits the cap, `noBotOwesAction` holds, and no `console.error` was logged. `"an unreachable money goal does not stall"`: `moneyGoal` 150, `setsToWin` 5, `deckCount` 1, 30 games, cap 300 turns, same assertions and bots finish with at least as many sets as at the start (review focus 5).
- [ ] **Step 2: Run** the three files; expected FAIL until the planner satisfies them (fix real problems in the planner, never loosen a threshold).
- [ ] **Step 3: Implement** the test helpers and parametrisation only.
- [ ] **Step 4: Run** `bun test src`; expected PASS.
- [ ] **Step 5: Commit**: `test: bot fairness, planner stress and timing budget`.

---

### Task 13: Arena, tuning and report

**Files:**
- Create: `bot/arena.ts`, `bot/arena.test.ts`, `server/scripts/bot-arena.ts`, `docs/superpowers/reports/2026-11-29-bot-arena.md`
- Modify: `server/package.json` (`"bot-arena": "bun scripts/bot-arena.ts"`), `bot/weights.ts` (tuning only)

**Interfaces:**
- Produces: `runArena(opts: { games: number; players: 2 | 3 | 4 | 5 | 6; seed: number; settings?: Partial<GameSettings> | "matrix" }): Promise<ArenaResult>` with `ArenaResult { plannerWins: number; games: number; winRate: number; ci95: [number, number]; meanTurns: number; stalls: number; exceptions: number; rejectedCandidates: number; decisionMs: { p50: number; p90: number; max: number } }`. Seat 0 rotates among games: the planner plays one seat, `LegacyBot` the rest, through `createBotDriver` with a bot that routes by player id.

- [ ] **Step 1: Write the failing test** `arena.test.ts`: `"runs four games, same seed gives the same result, and reports every field"`.
- [ ] **Step 2: Run** it; expected FAIL.
- [ ] **Step 3: Implement** `runArena` and the CLI (`--games`, `--players`, `--seed`, `--settings`); the CLI prints the table of results.
- [ ] **Step 4: Run** `bun test src/engine/bot/arena.test.ts`; expected PASS.
- [ ] **Step 5: Run the arena** in the background: `bun run bot-arena --games 400 --players 2 --seed 1` and `--players 4`; save the output. Gates: zero stalls, zero exceptions, timing budgets met, rejected candidates near zero. Tune `weights.ts` for at most three rounds when a target is missed, never trading play that looks odd for win rate. Generate two `DEBUG_BOT=1` game transcripts (one 2-player, one 4-player) into `docs/superpowers/reports/`.
- [ ] **Step 6: Write the report** (`2026-11-29-bot-arena.md`: settings, results per round, what changed in `weights.ts`, misses against the targets, where the transcripts still look silly) and **commit** (`arena.ts`, test, script, `package.json`, `weights.ts`, report): `feat: bot arena and tuning report`.
- [ ] **Step 7: Hand over** the report and transcripts to the owner before anything is deployed. Deploying is a separate step after approval: push, then `NODE_USE_ENV_PROXY=1 FLY_API_TOKEN=proxyinjected node scripts/fly-deploy.mjs <full-sha>`; the website needs no redeploy.
