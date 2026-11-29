# Bot AI: play like a sensible human

Status: draft for approval. Nothing is built until this is approved.

## Why

The bots in Co-Opoly Deal make moves a person would call silly. The owner named
four habits and said the bots should "function like a sensible human":

1. **Forced Deal for the same card.** The bot plays a Forced Deal that swaps a
   card for the same colour (or an equivalent card), spending a card and a move
   for nothing.
2. **Overpaying.** Asked for 5M while holding a 5M and a 4M, it hands over both
   (9M). The same happens with property cards.
3. **Dumping Just Say No into the bank.** The card that protects the bot is
   banked as if it were a 4M coin.
4. **Wildcards stay put.** A wildcard is never moved onto an almost-complete set,
   so the bot cannot charge a bigger rent next turn.

These are symptoms. The cause is that `server/src/engine/bot.ts` is a fixed
priority list: it plays the first card it finds in a set order, with no idea what
the move is worth. A fifth and sixth silly habit will turn up after these four
are patched. The fix is for the bot to *evaluate* moves the way a person does:
"what does this do for me, and for them?"

The bot also ignores things the game gained recently: the money goal (a player
needs the sets **and** the bank total), the deck count, and moving houses and
hotels.

## What "sensible human" means (the bar)

A bot is sensible when a watching player would rarely say "why did it do that?".
It is **not** the same as strong. A sensible human:

- plays moves that visibly help (a set closer, more rent, a threat removed);
- does not waste cards or moves, and does not give away more than it owes;
- keeps the cards that protect them and uses them when it matters;
- notices who is about to win and reacts;
- knows what it needs to win under the current settings (sets, money goal);
- makes no moves that need a rules lawyer to explain.

## Goals

1. Every named habit above is gone, each pinned by a regression test.
2. The bot decides by the value of a move, in every decision it makes: which
   card to play and where, rent colour and target, who to steal from, what to
   pay, whether to say no, what to bank, what to discard, which colour a received
   wildcard takes.
3. The bot knows the active settings and plays to win under them: `setsToWin`,
   `moneyGoal` (sets and bank), `allowDuplicateSets`, `movesPerTurn`,
   `requireHouseBeforeHotel`, `wildcardFlipCountsAsMove`, `deckCount`.
4. The bot uses the moves the human has: moving a wildcard between sets
   (`rearrangeProperty`) and moving a house/hotel (`moveBuilding`), not just
   playing cards.
5. The bot is fair: it decides from what a human at that seat could see.
6. The bot never stalls the game and never throws a decision into the driver:
   the existing invariant "no bot owes an action" still holds.
7. A new self-play arena measures the new bot against the old one, so "smarter"
   is a number and not a feeling.

## Non-goals

- Difficulty levels, bot personalities, or a setting to pick a bot style.
- Machine learning or training.
- Any change to game rules, the wire protocol, the client, or card art.
- Changing how fast bots move (`botSpeed` delays stay as they are).
- Bot chat or explanations shown to players.

## Anti-goals (failure even if the tests pass)

- A bot that peeks at opponents' hands or the deck order.
- A bot that is slow: a thinking pause a player can notice, or one that pegs the
  single small Fly machine the game runs on.
- A bot that wins by a trick that looks like cheating or a bug to a human.
- A bot that is random in a way that makes it look silly some of the time (the
  current "70% chance to say no" style). Humans are consistent.
- A bot too passive to finish games: games must still end.

## Constraints

- Bun + TypeScript, the existing `GameEngine` stays the **only** source of rules.
  The bot must not re-implement legality; it asks the engine.
- Public API of `BotPlayer` stays: `playTurnAsync(state, botPlayerId, onStateChange?)`,
  `playTurn(state, botPlayerId)` (sync), `respondToAction(state, botPlayerId)`.
- `createBotDriver` (`bot-driver.ts`) keeps its contract. One change is needed
  there: received wildcards are currently assigned `availableColors[0]`; the bot
  must choose (new method on `BotPlayer`).
- Runs on one shared-CPU Fly machine with 512 MB, with several rooms at once.
  A decision must be cheap (budget below).
- Bots exist in rooms of 2 to 6 players, `deckCount` 1 to 4, any combination of
  settings the sanitizer allows.
- Existing tests keep passing, including the seeded bot-driver stress test.

## Approaches considered

| | Idea | Trade-off |
| --- | --- | --- |
| A | **Patch the priority list**: fix each named habit with a new rule | Smallest change. But each rule is a special case; new silly habits keep appearing, and nothing knows about the money goal or deck count. |
| B | **Evaluate-and-plan** *(chosen)*: list the legal moves, try each on a copy of the game with the real engine, score the resulting position, play the best sequence for the turn | Fixes the whole class of bugs. The same code handles every setting. Testable move by move. Costs CPU, controlled by a budget. |
| C | **Simulation search** (play out many random games from each move, with guessed opponent hands) | Strongest. Heavy on a small machine, hard to test and to explain, and the owner asked for "sensible", not "strongest". Not needed to reach the bar. |

The owner approved B. C can be built later on top of B's move list and
evaluation if wanted; B does not block it.

## Design

### 1. What the bot may know (fairness)

The bot decides from a **view**: its own hand; every player's bank, properties,
houses and hotels (public); opponents' hand *sizes*; the discard pile (public);
the deck's *size*; the settings. It also knows the game's card list (the deck
is `deckCount` copies of the official 106), so it may count the cards it cannot
see: `unseen = all copies - own hand - everything on the table - discard pile`.
That is what a careful human does and it is used for odds, such as "is a Just
Say No likely in their hand", and "how many cards can still finish this set".

The bot never reads an opponent's hand or the order of the deck. The view is
built by a function that **does not copy those fields at all**, so a decision
cannot depend on them by accident. A test shuffles opponent hands and deck
order and requires identical decisions.

### 2. Moves (candidates)

For the current state the bot lists every legal move, by asking the engine
(a move that throws is not legal and is dropped):

- bank a card (any non-property card with value);
- play a property card, or a wildcard in each colour it can take, into an
  existing set or a new set (when `allowDuplicateSets`);
- play each action card with each sensible parameter: Rent to each colour the
  card allows, Rent Wild to each opponent, Debt Collector and Sly Deal to each
  opponent / card, Forced Deal to each (own card, their card) pair, Deal
  Breaker to each complete set, Birthday, Pass Go, Double the Rent, House and
  Hotel to each eligible set;
- move a wildcard to another set (`rearrangeProperty`), move a house/hotel
  stack to another complete set or to the bank (`moveBuilding`);
- end the turn.

### 3. Evaluating a position

A function scores a position **from one player's side**: how good it is for the
bot relative to the opponents. It combines, with weights kept together in one
file so they can be tuned by the arena:

- **Win progress.** Complete sets toward `setsToWin` (counting distinct colours
  when duplicates are off); partial sets by how many cards are held and how many
  of the missing cards can still come (from the unseen count). A position that
  has already won is worth more than anything else.
- **Money.** Bank value, with diminishing returns once the bank covers likely
  rent. When `moneyGoal` is set, the distance to the goal matters: with the sets
  done and the bank short, money is worth much more; with the money done and
  sets missing, properties are.
- **Rent potential.** What the bot could charge now with the rent cards it
  holds, set sizes and buildings, including Double the Rent.
- **Hand quality.** Cards that will be useful next turn (a matching rent card,
  a property for a set in progress, Just Say No kept for defence) are worth
  more than their face value; dead cards are worth less.
- **An empty hand is a fresh hand.** A player who starts their turn with no
  cards draws 5 instead of the usual `drawCardsPerTurn` (2 by default;
  `startTurn` in the engine). So ending a turn with an empty hand is worth
  `5 - drawCardsPerTurn` extra cards, and a person plays toward it: with three
  cards left and three moves, play all three rather than keep one back for no
  reason. The evaluation counts this bonus for the position after the bot's
  last move, so the planner finds "play everything" plans on its own. It is
  weighed against what holding a card is worth, not placed above it: a bot
  does not throw away a Just Say No or a Deal Breaker just to empty its hand,
  but it does bank the dead card that stands between it and an empty one.
  Pass Go counts too: it draws two, so playing it can also be what empties or
  refills the hand. The bonus is computed from the settings, so it is smaller
  with a high `drawCardsPerTurn` and gone at 5.
- **Safety.** A complete set exposed to Deal Breaker; a small bank against
  rent from an opponent with a strong set; cards on the table that are cheap to
  lose versus costly.
- **Opponents.** Each opponent's win progress, weighted so the leader counts
  most. Moves that hurt the leader (Sly Deal, Deal Breaker, Forced Deal taking
  their key card) are worth more when someone is close to winning.

### 4. Planning a turn

Within a turn the bot searches sequences of moves up to the moves it has left
(`movesPerTurn` minus plays so far; free moves such as flipping a wildcard are
included). It keeps the best few partial plans at each step (a beam search) and
plays the first move of the best complete plan, then **re-plans** after each
move, because the world changed (a draw from Pass Go, a payment received, a
Just Say No).

Moves that depend on things the bot cannot see (Pass Go's draw, an opponent's
answer to a rent or steal) are scored by an expectation, not by running them
for real: a draw is worth the average value of the unseen cards; a rent is
worth `amount` the opponent can pay, reduced by the chance they hold Just Say
No (from the unseen count). The engine is used on a copy of the view for the
moves it can simulate exactly.

The plan includes **not playing** a card: a Forced Deal that scores no better
than doing nothing is not played, which removes habit 1 by construction, and
ending the turn early is allowed (with the hand-limit discard step after).

### 5. Answering actions

- **Paying.** Choose the set of cards to hand over that covers the amount with
  the smallest loss: exact change if there is one, otherwise the smallest
  overpay; bank cards before properties; incomplete-set properties before
  complete-set properties; buildings last; the cheapest set of assets by
  evaluation. The engine's rule (you must give everything if you cannot cover
  the amount) is respected. Fixes habit 2.
- **Just Say No.** Say no when the loss from accepting is larger than the value
  of keeping the card (a Deal Breaker on a set that is winning the game: always;
  a 1M rent: never). Countering a counter is decided the same way. No dice.
  The existing `getBotId` helper that always treats the bot as the source in
  a counter chain is a bug and goes away.
- **Received wildcards** (Forced Deal / Sly Deal / paid in rent): the colour
  chosen is the one with the best evaluation.

### 6. Banking and discarding

- Bank by evaluation: low-value and dead cards first; keep Just Say No and
  Deal Breaker unless the bank is short for the money goal or the hand would
  overflow and nothing else is worth less (habit 3); a property is never banked.
- Discard to the hand limit the same way: the least valuable card by
  evaluation, not simply the cheapest face value.

### 7. Rent, steals, buildings (the details that make it look smart)

- Rent: choose the colour and the target that bring in the most, given what the
  target can pay, and the matching colours the bot can charge. Wildcards move to
  the set that raises the next rent or completes a set (habit 4). Double the
  Rent is used only when the bot has the second move to play the rent after it.
- Sly Deal / Forced Deal / Deal Breaker go after the card or set that most helps
  the bot or hurts the leader.
- Houses and hotels go where they add the most rent; `moveBuilding` is a normal
  candidate (rescue a building, or bank it for the money goal).

### 8. Safety net

Any exception, or a decision that runs over its time budget, falls back to the
current priority-list bot, kept as `legacy` for this purpose. A move the engine
rejects is dropped and the next best is tried; with nothing left the bot ends
its turn. The driver's retry logic and "force-accept" safety stay. A plan always
spends a move or ends the turn, so it cannot loop.

`BOT_STRATEGY=legacy|planner` (default `planner`) picks the strategy, so a bad
release can be rolled back with one environment variable.

### 9. Pace

- Budget: a full turn decision under 150 ms at the 90th percentile and never
  over 400 ms, measured on the largest case (6 players, `deckCount` 4, hand 10+).
  The search is limited by a time check, not only by counts: when the budget is
  spent, it plays the best plan found so far.
- The existing `botSpeed` pauses between moves stay unchanged.

## How we know it worked

1. **Scenario tests, one per habit.** Hand-built game states with the real
   engine, asserting the bot: does not swap equal cards; pays exactly 5M from
   5M+4M; holds Just Say No; moves a wildcard onto the nearly complete set when
   it has a matching rent card; picks the highest-rent colour; plays out its
   last three cards (all three moves) so it starts the next turn with five
   fresh ones, but keeps a Just Say No rather than empty its hand for it; and
   so on. Each named habit has at least one test that fails on the old bot.
2. **Money-goal and settings tests.** With a goal set and the sets done, the bot
   banks; with the bank done and sets missing, it plays properties. The same for
   `setsToWin`, duplicates off, `wildcardFlipCountsAsMove`.
3. **Fairness test.** Same state, shuffled opponent hands and deck order:
   identical decisions.
4. **Stall/stress test.** The existing seeded bot-driver stress test, extended to
   run on the new bot across player counts, deck counts and settings: every game
   finishes, no bot owes an action, no exception reaches the driver.
5. **Arena.** `bun run bot-arena` plays seeded self-play games, new bot against
   the old bot with seats rotated, and prints win rate with a confidence
   interval, average game length, exceptions, stalls, and decision times.
   Acceptance (my starting numbers, to adjust once the first run shows what is
   reasonable): in 2-player, the new bot wins at least 65% of 400 games; in
   4-player (one new vs three old), at least 40% (fair share is 25%); zero
   stalls and zero exceptions; decision-time budget met.
6. **Readable game log.** `DEBUG_BOT=1` prints, for each decision, the move
   chosen with a one-line reason and the best alternatives with scores, so the
   owner can read a bot game and say where it still looks silly.

## Rollout

The change is server only. After approval of the plan and implementation:
merge, then redeploy the Fly machine (`scripts/fly-deploy.mjs <sha>`); the
website does not need a new deployment. `BOT_STRATEGY=legacy` is the rollback.

## Left to the builder

File layout (suggested split: view, candidates, evaluate, planner, payments,
responses, discard, arena), the exact weights and their tuning, beam width and
depth, how expectations for hidden information are computed, tie-breaking
(deterministic, with a seeded hook for tests), and how the legacy bot is kept
for the fallback and the arena.

## Calls I made (for the owner to check)

- Bots are deterministic: same situation, same decision (no dice), so they
  look consistent.
- Counting unseen cards from the public information is allowed, because a
  careful person at the table can do it; reading hidden hands or the deck is not.
- The 150 ms / 400 ms budget and the arena win-rate targets are my starting
  figures.
- `BOT_STRATEGY` is a rollback switch, off the user-facing settings.
- The legacy bot stays in the code only as a fallback and an arena opponent.

Calls added after the reviewer read the design:

- **The arena is a report, not a gate that loops forever.** The hard gates are
  the scenario tests, the fairness test, zero stalls/exceptions and the time
  budget. The win-rate figures are targets: the builder tunes for at most three
  rounds, then stops and hands over the arena output and `DEBUG_BOT=1`
  transcripts, so the owner judges "does it look sensible" before more tuning.
  Tuning is not allowed to buy win rate with play that reads as odd.
- **Settings region.** The stress test and arena cover the settings a real game
  can finish under: `moneyGoal` up to 60, `setsToWin` up to 4, `deckCount` 1 to
  4, players 2 to 6, all the boolean rules. Outside that region (for example a
  150M goal with one deck, which holds only about 190M of bankable cards, and
  which no bot can finish) passing means: no stall, no exception, and the bot
  keeps playing sets; a turn cap ends the test. Detecting an unreachable goal
  and ignoring it is left to the builder.
- **Time budget.** Overrunning the soft limit plays the best plan found so far;
  only a thrown error or the hard limit falls back to the legacy bot.
- **`scripts/fly-deploy.mjs` is in scope** for one small change: pass
  `BOT_STRATEGY` through to the machine's environment (default `planner`) and
  one line in `docs/DEPLOY.md`, so the rollback switch is real. Each deploy
  rewrites the machine's environment, so a hand-set variable would be lost.
- Per-bot-instance strategy, so the existing stress test can stay on the legacy
  bot while a new planner stress run covers the new one; the legacy bot is
  frozen as the arena baseline; free moves (wildcard flips, building moves) are
  capped per turn in the search; bots still never target a disconnected player.
