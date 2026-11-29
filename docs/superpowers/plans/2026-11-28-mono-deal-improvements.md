# Mono-Deal Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the house/hotel payment bug, the bot stalls, the clipped table on phones and Macs and the laggy wildcard drag, and add house/hotel moves, a money objective, a deck-count option and the uploaded card design.

**Architecture:** Rules live in `GameEngine` and `models/types.ts` (settings plus `sanitizeSettings`). A new `MOVE_BUILDING` WebSocket message carries house/hotel moves. Bot driving moves out of the WS closure into a testable `bot-driver.ts`. On the client, buildings reuse the existing pointer-drag and `data-touch-drop` zones. A `ZoomToFit` wrapper scales the whole table to the window. New card faces under `cards/design/` sit behind `GameCard`'s unchanged props.

**Tech Stack:** Bun, Hono, TypeScript, `bun:test` (server); React 19, Vite 7, Zustand, Framer Motion (client); Playwright (pre-installed globally) for verification scripts only.

**Spec:** none written. The decisions are in § Decisions below. Visual spec for card faces: `docs/design/monodeal_cards.html` (already copied into the repo, uncommitted; Task 1 commits it).

## Global Constraints

- Branch `claude/ecstatic-bell-swhzba`. Every commit message ends with these two lines:
  `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_015tDS3t7X6K7arjrYCHeudd`.
- No `node_modules` exist yet. Install with `cd server && bun install` and `cd client && bun install --frozen-lockfile`.
- Server gate: `cd server && bun test` passes. Client gate (mirrors CI): `cd client && bunx tsc -b --noEmit` and `bunx eslint src/i18n` pass. Repo-wide client lint already has 33 errors, so do not try to fix it.
- Every key added to `Translations` (`client/src/i18n/index.ts`) must exist in all 15 locale files: `ar bn de en es fil fr hi id mr pt-BR ta te ur vi`. Write real translations, not English copies.
- Settings arriving through `UPDATE_SETTINGS` or `POST /api/rooms` go through `sanitizeSettings`.
- One copy of the deck stays the official 106 cards (20 money, 28 property, 11 wild, 34 action, 13 rent). `createDeck(1)` must keep that composition.
- Value ranges: `moneyGoal` is `0` (off) or `10`–`150`; `deckCount` is `1`–`4`. Defaults are `0` and `1`.
- A house/hotel move costs a play only when `wildcardFlipCountsAsMove` is on. No new setting. (superseded 2026-11-29 — a building move always costs one move per card moved, see Decisions)
- Out of scope: bot AI changes for the money goal, showing money progress in the table chrome, translating the end-game "sets" line for money wins, and anything in `docs/IMPLEMENTATION.md` / `docs/PENDING_REFACTORS.md`.

## Decisions

**You decided:**
- Moves of houses and hotels are free or cost a play according to the existing "wildcard flip counts as a move" toggle. (superseded 2026-11-29 — moving a house and hotel stack to another set or to the bank costs 2 moves, one per card moved; a lone house or lone hotel costs 1. Always, whatever `wildcardFlipCountsAsMove` says; that setting only governs wildcard flips. A stack that needs 2 moves with 1 left is refused with a clear message, and the client does not offer a stack the turn cannot pay for.)
- A hotel moves only together with its house; a house with no hotel moves alone. Destinations are another complete set or the bank.
- Paying a debt with a house from a house-plus-hotel set sends the hotel to the payer's bank.
- Card counts already match the official deck and the discard pile already reshuffles into the draw pile (`GameEngine.drawCards`), so there is no change beyond regression tests.
- Money objective slider and deck-count option in game options; card faces from the uploaded HTML; fit the table to the window.

**My calls (correct me in review):**
- A new `MOVE_BUILDING` message rather than extending `REARRANGE_PROPERTY` (I recommended this; you didn't object).
- The money objective: a player wins only when they hold the required sets and the cards in their bank total at least `moneyGoal`. It is checked for the player who just banked or just received money, and for the player whose sets just changed; whichever of the two requirements is met last ends the game (revised 2026-11-29 per product owner: the money goal is required in addition to the sets).
- A stack moved to a set with duplicates of that color goes to the first complete set of that color that can take it.
- "Wildcard drag slows the game" means the drag interaction is laggy. If you meant something else, say so before Task 10.
- Card faces keep the existing `--p-*` property colors (so themes still recolor bands) and use the uploaded file's hex values for money and action backgrounds. Description text on action faces uses the existing translated subtitles, not the long English sentences in the HTML.
- Below 132px card width a "mini" variant drops the printed rent table and caption and enlarges the banner, because the full table is unreadable at hand sizes.

## Review Focus

- A room snapshot saved before this change (no `moneyGoal`/`deckCount`) restores with default values. Pinned in Task 2.
- A client sends `deckCount: 1e9` or `moneyGoal: -5` through `UPDATE_SETTINGS`. Pinned in Tasks 2 and 3.
- A hotel with no house (legal when `requireHouseBeforeHotel` is off) is moved, banked or paid with. Pinned in Tasks 1 and 4.
- Dialogs and bottom sheets sit inside the scaled table and fall outside the viewport, because a CSS transform makes a `position: fixed` child relative to the transformed parent. Pinned in Task 9.
- The new card aspect ratio (220:370 instead of 2:3) leaves hands, fans and stacks too short or clipped. Pinned in Task 14.

## File Structure

- Create: `server/src/engine/bot-driver.ts`, `server/src/engine/bot-driver.test.ts`, `server/src/engine/deck.test.ts`, `server/src/models/types.test.ts`
- Create: `scripts/e2e/harness.cjs`, `scripts/e2e/layout-check.cjs`, `scripts/e2e/drag-perf.cjs`, `scripts/e2e/resume-check.cjs`
- Create: `client/src/utils/zoom-scale.ts` (+ `.test.ts`), `client/src/hooks/useViewportSize.ts`, `client/src/components/common/ZoomToFit.tsx`
- Create: `client/src/components/cards/design/` — `constants.ts`, `card-design.css`, `icons.tsx`, `MoneyText.tsx`, `PropertyFace.tsx`, `WildFace.tsx`, `MultiWildFace.tsx`, `ActionFace.tsx`, `RentFace.tsx`, `MoneyFace.tsx`, `CardFace.tsx`
- Modify (server): `models/types.ts`, `engine/game-engine.ts`, `engine/deck.ts`, `ws/websocket-handler.ts`, `rooms/room-manager.ts`
- Modify (client): `types/game.ts`, `i18n/index.ts` and the 15 locale files, `components/lobby/GameSettingsPanel.tsx`, `App.tsx`, `components/game/GameTable.tsx`, `layout/GameTableCompact.tsx`, `layout/GameTableDesktop.tsx`, `layout/PlayerBoard.tsx`, `PropertySetDisplay.tsx`, `hooks/usePointerCardDrag.ts`, `hooks/useWebSocket.ts`, `cards/GameCard.tsx`, `CardHand.tsx`, `FannedCards.tsx`, `layout/TableObjects.tsx`, `components/dev/CardTestScreen.tsx`, `client/package.json`, `client/tsconfig.app.json`

---

### Task 1: Paying with a house banks the hotel on top

**Files:**
- Modify: `server/src/engine/game-engine.ts` — `removeCardFromTable` (~line 1930)
- Test: `server/src/engine/game-engine.test.ts` — new `describe("Paying with buildings")` after "Payment Mechanics" (~line 1491)

**Interfaces:** Produces nothing new. Task 4 relies on the same rule (a hotel never stays on a set without its house when the house leaves).

- [ ] **Step 1: Install and record the baseline.** Run `cd server && bun install && bun test`. Expected: all pass. Note the test count. `git add docs/design/monodeal_cards.html` and commit it with `docs: add card design reference`.
- [ ] **Step 2: Write the failing tests.** Reuse `startTestGame`, `givePlayerCard`, `makeProperty`, `makeMoney`, `makeAction` (see "Payment Mechanics"). Build a complete `PropertyColor.DarkBlue` set on player 2 and assign `set.house` (value 3) and `set.hotel` (value 4) directly. Player 1 plays `DebtCollector` (5M) at player 2. Tests:
  - `banks the hotel for the payer when the house under it is paid`: player 2 pays `[house.id, <2M bank card>]`. Assert player 1's bank has the house and the 2M card, `set.house` and `set.hotel` are both `null`, player 2's bank has the hotel, and player 2's set still has `SET_SIZE.darkBlue` cards.
  - `paying the hotel alone leaves the house`: player 2 pays `[hotel.id, <1M card>]`. Assert `set.house` is still the house and player 2's bank has no hotel.
  - `paying house and hotel together works in either order`: parametrize over `[house, hotel]` and `[hotel, house]`. Assert player 1's bank gets both, player 2's bank has neither, and the total count of cards across both players is unchanged.
  - `paying a hotel that has no house (requireHouseBeforeHotel off) leaves the set intact`.
- [ ] **Step 3: Run to confirm failure.** `cd server && bun test src/engine/game-engine.test.ts -t "Paying with buildings"`. Expected: the first test FAILS because the hotel stays on `set.hotel`.
- [ ] **Step 4: Fix `removeCardFromTable`.** In the branch where `set.house?.id === cardId`, if `set.hotel` is non-null, push it to `player.bank` and null it before returning the house. Add a one-line comment: a hotel cannot stay on a set with no house under it.
- [ ] **Step 5: Run `bun test`.** Expected: PASS, with the baseline count plus the new tests.
- [ ] **Step 6: Commit** `fix: paying with a house banks the hotel on top`.

---

### Task 2: Money objective (server)

**Files:**
- Modify: `server/src/models/types.ts` — `GameSettings` (:41), `DEFAULT_SETTINGS` (:53), `sanitizeSettings` (:71)
- Modify: `server/src/engine/game-engine.ts` — `checkWin` (~:2042), `playCardToBank` (~:639)
- Modify: `server/src/ws/websocket-handler.ts` — `handleUpdateSettings` (~:895)
- Modify: `server/src/rooms/room-manager.ts` — `prepareRestoredRoom` (~:119)
- Test: `server/src/models/types.test.ts` (new), `server/src/engine/game-engine.test.ts` (new `describe("Money objective")`), `server/src/rooms/room-manager.test.ts`

**Interfaces:**
- Produces: `GameSettings.moneyGoal: number` (0 = off); `export function bankTotal(player: Pick<Player, "bank">): number` in `types.ts`. Task 4 and Task 5 use both.

- [ ] **Step 1: Write the failing tests.**
  - `types.test.ts`: `sanitizeSettings({ moneyGoal: 3 }).moneyGoal === 10`; `{ moneyGoal: 0 }` gives `0`; `{ moneyGoal: 1e9 }` gives `150`; `{ moneyGoal: -5 }` gives `0`; `{ moneyGoal: "x" }` leaves the key absent.
  - `game-engine.test.ts` "Money objective": goal off (`0`) means banking 57M doesn't end the game. With `moneyGoal: 10`, banking a 10M card sets `phase === Finished` and `winner === player.id`. At `moneyGoal: 10`, a bank of 9M continues and 10M ends the game. Property and hand values don't count. A payment that lifts the receiver's bank to the goal ends the game with the receiver as winner. The sets win still works with a goal set. (superseded 2026-11-29 — the money goal is required in addition to the sets; see Decisions)
  - `room-manager.test.ts`: follow the existing restore tests. Restore a snapshot whose `settings` lacks `moneyGoal` and assert `getRoom(code).settings.moneyGoal === 0`.
- [ ] **Step 2: Run, expect FAIL** (`bun test`).
- [ ] **Step 3: Implement in `types.ts`.** Add `moneyGoal: number` to `GameSettings`, `moneyGoal: 0` to `DEFAULT_SETTINGS`, and `bankTotal`. In `sanitizeSettings` call `int("moneyGoal", 0, 150)`, then snap any value from 1–9 up to 10.
- [ ] **Step 4: Implement the win check.** Extend `checkWin`: after the sets test, `else if ((state.settings.moneyGoal ?? 0) > 0 && bankTotal(player) >= state.settings.moneyGoal)` finishes the game with `winner = player.id` (superseded 2026-11-29 — the money goal is required in addition to the sets; see Decisions). In `playCardToBank`, call `checkWin` right after the bank push and skip `tryAutoEndTurn` when the phase is no longer `Playing`.
- [ ] **Step 5: Sanitize and restore.** In `handleUpdateSettings` replace the raw spread with `{ ...game.settings, ...sanitizeSettings(settings) }`. In `prepareRestoredRoom` set `game.settings = { ...DEFAULT_SETTINGS, ...game.settings }`.
- [ ] **Step 6: Run `bun test`. Expected: PASS.** Then run `bun build server/src/index.ts --target=bun --outdir=/tmp/mono-build` as a syntax smoke test.
- [ ] **Step 7: Commit** `feat: money objective win condition`.

---

### Task 3: Multiple decks (server)

**Files:**
- Modify: `server/src/engine/deck.ts` — `createDeck`
- Modify: `server/src/models/types.ts` — settings, `sanitizeSettings`
- Modify: `server/src/engine/game-engine.ts` — `startGame` (~:298), `rematchGame` (~:314)
- Test: `server/src/engine/deck.test.ts` (new), `server/src/engine/game-engine.test.ts`, `server/src/models/types.test.ts`

**Interfaces:**
- Produces: `createDeck(copies = 1): Card[]`; `GameSettings.deckCount: number` (default `1`).

- [ ] **Step 1: Write the failing tests.**
  - `deck.test.ts`: `createDeck()` has 106 cards with the official composition per type (20/28/11/34/13). `createDeck(3)` has 318 cards, all ids unique, and every group is exactly 3× the single-deck count.
  - `game-engine.test.ts`: `startGame` with `deckCount: 2` leaves `deck.length + all hands === 212` with unique ids. `rematchGame` honors `deckCount` too. Regression for the reshuffle: set `state.deck = []`, put 3 cards in `discardPile`, call the draw path through `startTurn` (end a turn), and assert the next player received cards from the former discard pile and `discardPile` is empty. Add the same check with `deckCount: 4`.
  - `types.test.ts`: `sanitizeSettings({ deckCount: 99 }).deckCount === 4`, `{ deckCount: 0 }` gives `1`, `{ deckCount: 2.6 }` gives `3`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement `createDeck(copies = 1)`.** Reset `nextId` once at the start of the call, build the card list once per copy without resetting, and return the concatenation so ids stay unique within one game.
- [ ] **Step 4: Wire the setting.** Add `deckCount` to `GameSettings`/`DEFAULT_SETTINGS`, `int("deckCount", 1, 4)` in `sanitizeSettings`, and use `createDeck(state.settings.deckCount ?? 1)` in `startGame` and `rematchGame`.
- [ ] **Step 5: Run `bun test`. Expected: PASS.**
- [ ] **Step 6: Commit** `feat: deck count setting`.

---

### Task 4: Move houses and hotels (server)

**Files:**
- Modify: `server/src/models/types.ts` — `BuildingDestination` type, `ClientMessage` union (:319)
- Modify: `server/src/engine/game-engine.ts` — new `moveBuilding` next to `rearrangeProperty` (~:1496)
- Modify: `server/src/ws/websocket-handler.ts` — new `case "MOVE_BUILDING"` in `handleMessage` and `handleMoveBuilding`
- Test: `server/src/engine/game-engine.test.ts` — new `describe("Moving buildings")`

**Interfaces:**
- Consumes: `bankTotal`/`checkWin` money rule from Task 2; the paid-house rule from Task 1.
- Produces: `export type BuildingDestination = { kind: "set"; color: PropertyColor } | { kind: "bank" }`; `GameEngine.moveBuilding(state: GameState, playerId: string, cardId: string, to: BuildingDestination): void`; message `{ type: "MOVE_BUILDING"; payload: { cardId: string; to: BuildingDestination } }`. Task 8 sends this message.

- [ ] **Step 1: Write the failing tests.** Add a helper `placeCompleteSet(player: Player, color: PropertyColor, opts?: { house?: boolean; hotel?: boolean }): PropertySet` that pushes a complete set with `SET_SIZE[color]` property cards and optional house (value 3) and hotel (value 4) cards. Tests:
  - `moves a lone house to another complete set`.
  - `moves a hotel together with its house` (card id is the hotel's).
  - `dragging the house of a house+hotel stack moves both`.
  - `moving a stack to the bank banks both cards` (the set ends with `house` and `hotel` null).
  - `moves a lone hotel when requireHouseBeforeHotel is off`.
  - `rejects and leaves state unchanged` as an `it.each` over: target incomplete, target is Railroad, target already has a house, target is the same set, unknown card id, not the current player, a pending action exists, moving a hotel-only stack onto a set with no house while `requireHouseBeforeHotel` is on.
  - `is free by default and costs a play when wildcardFlipCountsAsMove is on` (with the setting on and `movesPerTurn: 1`, the turn advances after the move; with the setting off, `cardsPlayed` is unchanged). (superseded 2026-11-29 — see "what a move costs" in the engine tests: one move per card moved, regardless of the setting)
  - `with the setting on and no plays left, the move is rejected`.
  - `picks the first eligible set when the player owns two complete sets of the target color` (`allowDuplicateSets`).
  - `banking a stack can win a money-goal game` (`moneyGoal: 10`, existing bank 4M, stack worth 7M). (superseded 2026-11-29 — the money goal is required in addition to the sets; see Decisions)
- [ ] **Step 2: Run, expect FAIL** (method missing).
- [ ] **Step 3: Implement `moveBuilding`.** Order: `assertCurrentPlayer`; reject while a pending action or `ActionPending` exists; find the source set by house/hotel id; build the stack (house plus hotel when the set has a hotel on a house; a hotel with no house moves alone). Validate everything before mutating, as `rearrangeProperty` does. For a set destination pick the first complete, non-Railroad/Utility/Unassigned set of that color, other than the source, that can take every card in the stack (no house for a house, no hotel for a hotel, and a hotel needs a house when `requireHouseBeforeHotel` is on). Bank destination pushes the stack into `player.bank`. Cost: when `wildcardFlipCountsAsMove` is on, call `assertCanPlay` first, then `incrementPlays` and `tryAutoEndTurn` after the move. (superseded 2026-11-29 — the cost is one move per card moved, `incrementPlays` once per building, checked against the moves left before anything is touched.) Finish with `checkWin(state, player)` and `state.lastActivityAt = Date.now()`.
- [ ] **Step 4: Wire the message.** Add the type and union member; in the handler add the `case` and `handleMoveBuilding(ws, cardId, to)` copying `handleRearrangeProperty` (call `moveBuilding`, then `sendStateToAll`, `checkGameEnd`, `checkBotTurn`).
- [ ] **Step 5: Run `bun test`. Expected: PASS.**
- [ ] **Step 6: Commit** `feat: move houses and hotels between sets or to the bank`.

---

### Task 5: Bot driver extraction and stall fix

**Files:**
- Create: `server/src/engine/bot-driver.ts`
- Modify: `server/src/ws/websocket-handler.ts` — remove `botTurnLocks`, `pendingBotChecks`, `checkBotTurn`, `runBotTurnLoop` (~:708-879) and delegate
- Test: `server/src/engine/bot-driver.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface BotDriverDeps {
    getRoom(code: string): GameState | null;
    engine: GameEngine;
    bot: BotPlayer;
    onChange(code: string): void; // sendStateToAll + checkGameEnd
    retryDelayMs?: number;        // default 1000; tests pass 0
  }
  export function createBotDriver(deps: BotDriverDeps): {
    check(code: string): Promise<void>; // the old checkBotTurn
    idle(code: string): Promise<void>;  // resolves when no loop is running or queued
  };
  ```
- The root cause of the reported stall is unconfirmed. The loop returns silently in several places, stops after 50 iterations, and `checkBotTurn` has no `catch`. This task proves or rules each out with a test.

- [ ] **Step 1: Extract without changing behavior.** Move the loop into `createBotDriver` verbatim. `onChange` replaces the inline `sendStateToAll(roomCode); checkGameEnd(roomCode);` pairs. In the WS handler, `checkBotTurn = driver.check`. Run `bun test` and `bun build src/index.ts --target=bun --outdir=/tmp/mono-build`. Commit `refactor: extract bot driver`.
- [ ] **Step 2: Write the stress test.** In `bot-driver.test.ts`: a `mulberry32(seed)` PRNG that replaces `Math.random` per test (restored in `afterEach`); `randomSettings(rng): GameSettings` over `movesPerTurn` 1–5, `maxHandSize` ∈ {3, 7, 999}, `drawCardsPerTurn` 1–5, `setsToWin` 1–3, `moneyGoal` ∈ {0, 15, 30}, `deckCount` 1–2, `requireHouseBeforeHotel`/`wildcardFlipCountsAsMove`/`allowDuplicateSets` random, `botSpeed: "instant"`, `turnTimer: 0`; `noBotOwesAction(game): boolean` true when the game isn't `Playing`, or none of these hold: the first `pendingWildcardAssignments` entry belongs to a bot; `pendingAction` has an unresponded bot target or a Just Say No chain bot that owes a reply; there is no pending action and `turn.playerId` is a bot. The test `never leaves a bot owing an action` loops 300 seeds. Each game has one human seat plus 1–3 bots. A stand-in plays the human using `bot.playTurn` and `bot.respondToAction`. Each round does `await driver.check(code); await driver.idle(code); expect(noBotOwesAction(game)).toBe(true)`, then lets the stand-in act, up to 400 rounds or until `Finished`. Failures print the seed and settings.
- [ ] **Step 3: Run `bun test src/engine/bot-driver.test.ts`.** Expected: either FAIL (stall reproduced, note the seeds) or PASS (not reproducible from the server driver).
- [ ] **Step 4: Fix what the run shows.** For each distinct failure class, add a minimal regression test with the failing state and fix it. Regardless of the result, apply these two hardenings and test each: (a) `check` catches an exception from the loop, logs it, and re-runs once after `retryDelayMs`, at most 3 times in a row; (b) when the loop exits because it reached `MAX_ITERATIONS` while a bot still owes an action, it re-arms itself with another `check`. Tests: a stub `engine` whose `endTurn` throws once still ends with `noBotOwesAction`; a game needing more than 50 steps with all-bot seats still completes.
- [ ] **Step 5: Run `bun test`. Expected: PASS.** If Step 3 passed without failures, say so in the commit message and rely on Task 11 for the client-side cause.
- [ ] **Step 6: Commit** `fix: bot driver retries and never silently stops`.

---

### Task 6: E2E harness

**Files:**
- Create: `scripts/e2e/harness.cjs`

**Interfaces:**
- Produces:
  ```js
  async function withStack(fn)  // spawns `bun src/index.ts` (PORT=3000, ROOM_PERSISTENCE=false) and `vite` (port 5173), runs fn, kills both
  async function stageGame({ bots, devSetup })
    // returns { roomCode, playerId, playerName }
  async function openGame(browser, staged, viewport) // returns page
  ```
  Tasks 8–11 and 14 use these.

- [ ] **Step 1: Implement `withStack`.** Wait for `GET /health` on 3000 and for Vite's port to answer. Always kill child processes in a `finally`.
- [ ] **Step 2: Implement `stageGame`.** In a Playwright page context, `POST /api/rooms`, open a WebSocket to `ws://localhost:5173/ws`, send `JOIN_ROOM`, capture `playerId` from `ROOM_JOINED`, send `ADD_BOT` `bots` times and `START_GAME`. `devSetup(send, getState)` is an optional callback for `DEV_*` messages and plays that stage the table (the DEV messages are ungated; see `handleDevInjectCard`). Close the staging socket afterwards.
- [ ] **Step 3: Implement `openGame`.** Seed `localStorage["coopoly-settings"]` with `{ state: { playerId, playerName, roomCode, ... }, version: 0 }` (the persisted keys are listed in `useGameStore.ts` `partialize`), set the viewport, open `/game/<code>`, and wait until a hand card renders.
- [ ] **Step 4: Smoke test.** Add a `require.main === module` block that stages a 3-bot game, opens it at 1280×800, and saves a screenshot to the scratchpad directory. Run `bun install` in `server/` and `client/` first, then `node scripts/e2e/harness.cjs`. Expected: screenshot shows the table with three opponents.
- [ ] **Step 5: Commit** `test: e2e harness for table checks`.

---

### Task 7: Money objective and deck count in game options (client)

**Files:**
- Modify: `client/src/types/game.ts` — `GameSettings` (:47), `DEFAULT_SETTINGS`, the "Crazy" rule set (:~113, lists every field), `settingsMatchRuleSet` keys (:~140)
- Modify: `client/src/i18n/index.ts` — `gameSettings` interface (:285); all 15 locale files
- Modify: `client/src/components/lobby/GameSettingsPanel.tsx` — after the "Sets to win" block (~:580)

**Interfaces:**
- Consumes: `moneyGoal`, `deckCount` from Tasks 2 and 3 (same names and ranges on the wire).
- Produces: i18n keys `gameSettings.moneyGoal`, `moneyGoalHint`, `deckCount`, `deckCountHint`.

- [ ] **Step 1: Add the fields** to the client `GameSettings`, `DEFAULT_SETTINGS` (`moneyGoal: 0`, `deckCount: 1`), the Crazy rule set (`moneyGoal: 0`, `deckCount: 1`), and the `settingsMatchRuleSet` key list.
- [ ] **Step 2: Run `bunx tsc -b --noEmit`.** Expected: errors listing the missing i18n keys only after Step 3; right now it passes. Add the four keys to the `Translations` interface, then confirm tsc now fails once for each locale file.
- [ ] **Step 3: Add the strings to all 15 locales.** English: "Money goal" / "First player to bank this much wins, alongside the sets rule. Off by default." (superseded 2026-11-29 — the money goal is required in addition to the sets; see Decisions) / "Decks" / "How many full decks are shuffled together. More cards, longer games."
- [ ] **Step 4: Build the controls.** Money goal follows the turn-timer pattern (~:487): a toggle (on writes `moneyGoal: 30`, off writes `0`) plus a range input `min=10 max=150 step=5` shown while on, with the value displayed as `M{n}`. Deck count is a range input `min=1 max=4`, value shown as a number. Both are disabled for non-hosts exactly like the sibling sliders.
- [ ] **Step 5: Run `bunx tsc -b --noEmit`, `bunx eslint src/i18n`, `bun run build`.** Expected: all pass.
- [ ] **Step 6: Visual check.** Run the harness stack, open the lobby settings panel, and screenshot it at 390×844 and 1280×800. Confirm the new rows align with their siblings.
- [ ] **Step 7: Commit** `feat: money goal and deck count options`.

---

### Task 8: Move houses and hotels (client)

**Files:**
- Modify: `client/src/types/game.ts` — `BuildingDestination` type
- Modify: `client/src/App.tsx` (~:710, next to `onRearrangeProperty`), `components/game/GameTable.tsx` (props at :54, :91; passes at :571, :588), `layout/GameTableCompact.tsx` (:49, :76, :371), `layout/GameTableDesktop.tsx` (:37), `layout/PlayerBoard.tsx` (:28, :49, :67), `PropertySetDisplay.tsx` (:342)
- Test: `scripts/e2e/` (inline check below)

**Interfaces:**
- Consumes: the `MOVE_BUILDING` message from Task 4.
- Produces: prop `onMoveBuilding?: (cardId: string, to: BuildingDestination) => void`, threaded the same way as `onRearrangeProperty`.

- [ ] **Step 1: Thread `onMoveBuilding`** from `App.tsx` (`send({ type: "MOVE_BUILDING", payload: { cardId, to } })`) through `GameTable`, both layouts and `PlayerBoard` to `PropertySetDisplay`.
- [ ] **Step 2: Make buildings draggable.** In `PropertySetDisplay`, `isDraggable` also covers `CardType.House` and `CardType.Hotel` (same `isYou && isCurrentTurn` guard, same `touchAction: "none"`). Add prop `onBuildingDrop?: (card: Card, target: TouchDropSpec) => void`. In `handlePointerUp`, a drag of a building calls `onBuildingDrop`; a short tap on a building does nothing (no flip dialog).
- [ ] **Step 3: Resolve the drop** in `PlayerBoard`: `kind === "set"` calls `onMoveBuilding(card.id, { kind: "set", color })`, `kind === "bank"` calls `onMoveBuilding(card.id, { kind: "bank" })`, `"new-set"` is ignored. Drop zones already exist (`data-touch-drop` at `TableObjects.tsx:519/533`).
- [ ] **Step 4: Run `bunx tsc -b --noEmit`.** Expected: PASS.
- [ ] **Step 5: E2E check.** Stage a game with `devSetup` giving the player two complete sets (`DEV_GIVE_COMPLETE_SET`) plus a House and a Hotel (`DEV_INJECT_CARD`) played onto the first set. Open the game and use `page.mouse` to drag the hotel onto the second set. Expected: both cards end up on the second set. Drag the house to the bank. Expected: the bank count rises by 1 and the stack holds no house. Save screenshots to the scratchpad.
- [ ] **Step 6: Commit** `feat: drag houses and hotels between sets or to the bank`.

---

### Task 9: Fit the table to the window

**Files:**
- Create: `client/src/utils/zoom-scale.ts`, `client/src/utils/zoom-scale.test.ts`, `client/src/hooks/useViewportSize.ts`, `client/src/components/common/ZoomToFit.tsx`, `scripts/e2e/layout-check.cjs`
- Modify: `client/src/components/game/GameTable.tsx` (layout switch near :536-600), `client/package.json` (script `"test": "bun test src"`), `client/tsconfig.app.json` (exclude `src/**/*.test.ts`)

**Interfaces:**
- Produces: `computeZoomScale(a: { viewportW: number; viewportH: number; minW: number; minH: number; floor?: number }): number` returning `clamp(min(1, viewportW/minW, viewportH/minH), floor ?? 0.5, 1)`; `ZoomToFit({ minW, minH, floor, children })`; `useViewportSize(): { w: number; h: number }`.

- [ ] **Step 1: Write the failing scale tests** in `zoom-scale.test.ts` (`bun:test`): a viewport at or above the minimum gives `1`; `h = 430` with `minH = 860` gives `0.5`; `h = 645` with `minH = 860` gives `0.75`; width limits as well (`w = 270`, `minW = 360` gives `0.75`); a result below the floor clamps to the floor; a bigger viewport never exceeds `1`.
- [ ] **Step 2: Run `cd client && bun test src`.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `computeZoomScale`, `useViewportSize` (`window.innerWidth`/`innerHeight`, updated on `resize` and `orientationchange`), and `ZoomToFit`: an outer `div` with `position: absolute; inset: 0; overflow: hidden`, an inner `div` with `position: absolute; top: 0; left: 0; width: ${100 / s}%; height: ${100 / s}%; transform: scale(s); transform-origin: 0 0`. Run the tests. Expected: PASS.
- [ ] **Step 4: Write `layout-check.cjs`** (uses the harness). Matrix: 1280×650, 1440×760, 1512×820, 390×664, 360×640, 412×780, each with 3 and 5 bots. Assertions per case: the active opponent's panel (`[data-table-panel]`) has `scrollHeight <= clientHeight + 1`; every hand card's bounding box is inside the viewport; after tapping a hand card the opened dialog's bounding box is fully inside the viewport. Save one screenshot per case. Print a table of pass/fail.
- [ ] **Step 5: Run it before the fix.** Expected: FAIL on the short viewports. Keep the output as the repro.
- [ ] **Step 6: Wrap the layout.** In `GameTable.tsx`, wrap only the layout element chosen by `layoutMode` in `<ZoomToFit>`: `minW 1024, minH 860` for the table layout; `minW 360, minH 760` for the compact layout. Dialogs, bottom sheets and the toast stay outside the wrapper. Grep the layout files for `position: "fixed"` and move anything that is a dialog out.
- [ ] **Step 7: Re-run `layout-check.cjs`.** If a case still fails, adjust the `minH`/`minW` constants only until every case passes with the smallest zoom-out.
- [ ] **Step 8: Run `bunx tsc -b --noEmit` and `bun run build`.** Expected: PASS.
- [ ] **Step 9: Commit** `fix: scale the table to fit short screens`.

---

### Task 10: Smooth wildcard drag

**Files:**
- Create: `scripts/e2e/drag-perf.cjs`
- Modify: `client/src/components/game/PropertySetDisplay.tsx` (`handlePointerMove` :178, ghost creation :203), `client/src/hooks/usePointerCardDrag.ts` (`handleMove` :89, ghost :110), `client/src/components/game/layout/TableObjects.tsx` / `PlayerBoard.tsx` (memoization)

**Interfaces:** Consumes the harness. Produces nothing for other tasks.

- [ ] **Step 1: Write `drag-perf.cjs`.** Stage a game (via `devSetup`) where the player has a Pink/Orange wildcard on the table in a Pink set plus an Orange property. Install a `requestAnimationFrame` sampler, press on the wildcard, move the mouse in 60 steps across a drop zone, release, and report p50, p95 and max frame time during the drag, plus the time from release to the updated DOM. Run it three times and print the medians.
- [ ] **Step 2: Run it and record the "before" numbers** in the scratchpad.
- [ ] **Step 3: Apply these optimizations one at a time, re-measuring after each, in this order:** (1) call `findDropZoneAt` at most once per animation frame and call `setActiveDropZone` only when the zone element changes, in both `PropertySetDisplay.handlePointerMove` and `usePointerCardDrag.handleMove`; (2) drop `filter: drop-shadow(...)` from the ghost (use no filter) and keep only the `transform` on the ghost; (3) `React.memo` for `PropertySetDisplay` plus stable callbacks so `onDragActiveChange` doesn't re-render every set; (4) only if frames are still slow, drop the spring entry animation on cards that already existed (`initial={false}` for non-new cards).
- [ ] **Step 4: Stop when p95 frame time is ≤ 24 ms or ≤ 70% of "before".** Headless Chromium is software-rendered, so judge by the ratio.
- [ ] **Step 5: Run `bunx tsc -b --noEmit`. Expected: PASS.** Drag a wildcard between sets in the harness once more and confirm the drop still works.
- [ ] **Step 6: Commit** with the before/after numbers in the message: `perf: smoother wildcard drag`.

---

### Task 11: Resync when the app returns to the foreground

**Files:**
- Modify: `client/src/hooks/useWebSocket.ts`
- Create: `scripts/e2e/resume-check.cjs`

**Interfaces:** Consumes the harness. Produces nothing for other tasks.

Why: refresh is the only fix found for "bots stopped", and nothing in the client detects a socket that stopped delivering after a phone slept (no `close` event fires on a half-open socket).

- [ ] **Step 1: Write `resume-check.cjs`.** In a staged game, listen with `page.on("websocket", ...)` for `framesent`. Dispatch `document.dispatchEvent(new Event("visibilitychange"))` with `visibilityState` forced to `"visible"` and `window.dispatchEvent(new Event("online"))`. Expected after the fix: a `JOIN_ROOM` frame is sent within 500 ms of each event. Before the fix: none.
- [ ] **Step 2: Run it, expect FAIL.**
- [ ] **Step 3: Implement in `useWebSocket`.** Track `lastMessageAt` on every message. On `visibilitychange` (when visible) and on `online`: if the socket isn't `OPEN`, call `connect()`; if it is, call `onOpenRef.current?.()` (the existing re-join path) and start a 4 s timer that closes the socket (so `onclose` reconnects) when `lastMessageAt` hasn't advanced past the time of the probe. Remove the listeners on unmount.
- [ ] **Step 4: Run `resume-check.cjs`. Expected: PASS.** Run `bunx tsc -b --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `fix: resync the socket when the page comes back`.

---

### Task 12: Card design foundation

**Files:**
- Create: `client/src/components/cards/design/constants.ts`, `card-design.css`, `icons.tsx`, `MoneyText.tsx`
- Modify: `client/src/components/dev/CardTestScreen.tsx` (route `/test/cards`)

**Interfaces:**
- Produces: `CARD_DESIGN_W = 220`, `CARD_DESIGN_H = 370`, `CARD_ASPECT = 370 / 220`, `MINI_WIDTH = 132`; `<Mm v={number} />` (renders `<span class="mm"><s>M</s>{v}<small>M</small></span>`, with the 10M size tweak from the HTML's `M()`); icon components `RailIcon, BulbIcon, TapIcon, HouseIcon, HotelIcon, CakeIcon, ArrowIcon, HatIcon` (paths copied from the HTML's `IC`); big `HouseArt`/`HotelArt` SVGs from the HTML's `HOUSE`/`HOTEL`.

- [ ] **Step 1: Port the CSS.** Copy the card rules from `docs/design/monodeal_cards.html` (the `unified card system` through the `money` rules, lines ~30–121) into `card-design.css`, renaming the root class `.card` to `.mdc` and prefixing every other selector with `.mdc`. Add `.mdc[data-mini] { ... }` overrides: hide `.cap` and `.desc em`, hide the rent table, raise banner and value-badge font sizes so the banner reads at ~8 px effective.
- [ ] **Step 2: Add the constants, icons and `Mm`** exactly as specified under Interfaces.
- [ ] **Step 3: Make `CardTestScreen` render a width switcher** (`?width=96|132|220`) so each face can be checked at all three sizes.
- [ ] **Step 4: Run `bunx tsc -b --noEmit` and `bun run build`. Expected: PASS.** Import the CSS in `main.tsx` or the face entry point and confirm the build still bundles it.
- [ ] **Step 5: Commit** `feat: card design foundation`.

---

### Task 13: Card faces

**Files:**
- Create: `PropertyFace.tsx`, `WildFace.tsx`, `MultiWildFace.tsx`, `ActionFace.tsx`, `RentFace.tsx`, `MoneyFace.tsx`, `CardFace.tsx` under `client/src/components/cards/design/`

**Interfaces:**
- Consumes: Task 12. Existing helpers from `types/game` (`RENT_VALUES`, `SET_SIZE`, `getPropertyName`, `getCardTypeLabel`, `PROPERTY_COLOR_HEX`) and `useI18n()`.
- Produces: `CardFace({ card, orientation, width, useSocialistTheme }: { card: Card; orientation?: "top" | "bottom"; width: number; useSocialistTheme: boolean }): JSX.Element`. It renders the `.mdc` root at the 220×370 design size with `data-mini` set when `width < MINI_WIDTH`. Task 14 mounts it inside `GameCard`.

- [ ] **Step 1: `PropertyFace`.** Banner colored with `var(--p-<color>)` and text color from the existing `PROPERTY_BAND_FG`; icon from the HTML's `SETICON` (railroad shows the rail icon, Water Works the tap, Electric Company the bulb); name from the existing name helper; value badge top-left; rent ladder from `RENT_VALUES[color]` with the fan icon for N cards and "FULL SET" on the last row; `rail-rows` class for railroads. Rent labels come from existing translations (`t.cardFaces.set`, `t.actions.rent`).
- [ ] **Step 2: `WildFace` and `MultiWildFace`.** Two banners (top/bottom), the second rotated 180° as in the HTML; `orientation === "bottom"` swaps which color is on top (the same rule as `PropertySetDisplay.getCardOrientation`); the shared rent table built from both colors' ladders. `MultiWildFace` for any wildcard with more than 2 colors, with the two rainbow bars and the hat icon; its body line comes from `t.cardFaces.anyColor`.
- [ ] **Step 3: `ActionFace`, `RentFace`, `MoneyFace`.** Action: the frame and circle layout, background from the HTML's `ACTIONS[].bg`, title `t.cardFaces.action`, circle text from `getCardTypeLabel`, description from the existing translated subtitle (`getActionSubtitle` in `GameCard.tsx`, exported for reuse), House and Hotel use the HouseArt/HotelArt, Pass Go uses the HTML's PASS GO block, Birthday uses the cake icon. Rent: split circle from `card.colors` for dual cards and the conic-gradient circle for wild rent. Money: backgrounds from the HTML's `MONEY` list.
- [ ] **Step 4: `CardFace` dispatch** by `card.type`. Names that appear on faces come from the same helpers the old faces used, so the socialist theme keeps working.
- [ ] **Step 5: Check at three widths.** Open `/test/cards?width=220`, `132`, `96` in Playwright, screenshot each, and compare the 220 shot against `docs/design/monodeal_cards.html` rendered in Chromium for: layout, banner colors, rent table values, badge positions. Fix visible differences.
- [ ] **Step 6: Run `bunx tsc -b --noEmit`. Expected: PASS.**
- [ ] **Step 7: Commit** `feat: card faces from the uploaded design`.

---

### Task 14: Mount the new faces and fix the aspect ratio

**Files:**
- Modify: `client/src/components/cards/GameCard.tsx` (`GameCard` :957, `CardBack` :1030, remove the old face functions), `client/src/components/game/PropertySetDisplay.tsx` (:64), `client/src/components/game/CardHand.tsx` (:79), `client/src/components/cards/FannedCards.tsx` (:62), `client/src/components/game/layout/TableObjects.tsx` (:39, :589)

**Interfaces:**
- Consumes: `CardFace`, `CARD_ASPECT`, `CARD_DESIGN_W`.
- Produces: `GameCard` keeps its current props (`card, onClick, selected, disabled, orientation, disableHover, scale, useSocialistTheme, width`).

- [ ] **Step 1: Mount.** In `GameCard`, set the outer box to `width × width * CARD_ASPECT` (times `scale`), and render `<CardFace>` inside a `div` sized 220×370 with `transform: scale(width * scale / CARD_DESIGN_W)` and `transform-origin: top left`. Keep the motion wrapper, selection ring, disabled filter and hover. Update `CardBack` to the new aspect.
- [ ] **Step 2: Replace every `* 1.5` card-height assumption** in the files listed above with `Math.round(width * CARD_ASPECT)`. Re-check the stack overlaps (`22`/`28`) against the new banner position: the banner occupies design y 30–92, so the overlap must reveal it fully at 76 and 88 px widths. Adjust them if it does not.
- [ ] **Step 3: Delete the old face code** (`PropertyBanner` through `RentCardContent` and `renderCardContent`) once nothing imports it. Run `grep -rn "renderCardContent\|PropertyCardContent" client/src` and expect no matches.
- [ ] **Step 4: Verify in the harness.** Stage a game with a hand of every card type (`DEV_INJECT_CARD`) and a table with several sets plus a house and hotel. Screenshot at 1280×800 and 390×844. Check: hand fan not clipped, stacks show full banners, drag ghost matches the card, opponent boards fit (re-run `layout-check.cjs`), and the wildcard flip dialog still renders. Fix any clipping by adjusting the container heights that assumed 2:3.
- [ ] **Step 5: Run `bunx tsc -b --noEmit`, `bunx eslint src/i18n`, `bun run build`, `cd ../server && bun test`.** Expected: all pass.
- [ ] **Step 6: Commit** `feat: use the uploaded card design everywhere`.

---

## Self-Review

- **Coverage:** money slider (2, 7), wildcard drag (10), bot stalls (5, 11), house/hotel moves (4, 8), house sale bug (1), deck counts and reshuffle (3), card design (12–14), decks option (3, 7), phone/Mac layout (9).
- **Risks:** Task 5's root cause is unconfirmed, and Task 9's `minH` constants are starting points tuned by `layout-check.cjs`. Task 14 changes every card's size and may need follow-up tuning of containers I haven't read.
