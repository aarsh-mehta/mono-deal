import {
  type ActionRef,
  type Card,
  CardType,
  type GameState,
  GamePhase,
  type Player,
  type PropertySet,
  PropertyColor,
  type TurnState,
  TurnPhase,
  type BuildingDestination,
  type PendingAction,
  type PlayActionPayload,
  SET_SIZE,
  RENT_VALUES,
  isSetComplete,
  bankTotal,
  rentFor,
  tableValue,
  DEFAULT_SETTINGS,
  type GameSettings,
} from "../models/types.ts";
import { createDeck, shuffleDeck } from "./deck.ts";

const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;

/**
 * A request that was sound when its sender made it and only arrived late: the
 * second half of a double tap, a play that crossed a state update on the way.
 * Nothing is wrong, so the table answers with the current state instead of an
 * error. Anything that was never valid still throws a plain Error.
 */
export class StaleRequestError extends Error {
  readonly stale = true;
  constructor(message: string) {
    super(message);
    this.name = "StaleRequestError";
  }
}

/** How long after their turn ended a player's late request still counts as late, not wrong. */
const RECENT_TURN_MS = 4_000;
/**
 * Longest a player may sit on a question put to them (pay up, place this
 * wildcard) in a room with a turn timer, as a floor: a short turn timer must
 * not give someone less time to count out a payment than to play a card.
 */
const MIN_RESPONSE_MS = 30_000;

export class GameEngine {
  /**
   * When each player's last turn ended, per game. Kept beside the game rather
   * than in it: it is only ever read to tell a late request from a wrong one,
   * so it has no business in a snapshot or on the wire.
   */
  private readonly turnEnds = new WeakMap<GameState, Map<string, number>>();

  /** When each game was last redealt for a rematch (see missingFromHand). */
  private readonly rematchedAt = new WeakMap<GameState, number>();

  private noteTurnEnd(state: GameState): void {
    const playerId = state.turn?.playerId;
    if (!playerId) return;
    let ends = this.turnEnds.get(state);
    if (!ends) this.turnEnds.set(state, (ends = new Map()));
    ends.set(playerId, Date.now());
  }

  /** True when `playerId` had the turn a moment ago, so a request from them is late rather than wrong. */
  private endedTurnRecently(state: GameState, playerId: string): boolean {
    const at = this.turnEnds.get(state)?.get(playerId);
    return at !== undefined && Date.now() - at <= RECENT_TURN_MS;
  }

  createGame(roomCode: string): GameState {
    return {
      id: roomCode,
      players: [],
      deck: [],
      discardPile: [],
      currentPlayerIndex: 0,
      phase: GamePhase.Waiting,
      turn: null,
      winner: null,
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      // Copy, don't alias: sharing one object across every room means an
      // in-place write to a room's settings silently rewrites the defaults
      // for every room created afterwards.
      settings: { ...DEFAULT_SETTINGS },
      isPublic: false,
    };
  }

  addPlayer(state: GameState, playerName: string): Player {
    // Finished rooms still take newcomers: the table sits on the end screen
    // until someone hits rematch, and whoever joins in the meantime should
    // be dealt into that next game.
    if (state.phase === GamePhase.Playing) {
      throw new Error("Game already started");
    }
    if (state.players.length >= MAX_PLAYERS) {
      throw new Error("Game is full");
    }
    const id = crypto.randomUUID();
    const player: Player = {
      id,
      name: playerName,
      hand: [],
      bank: [],
      properties: [],
      connected: true,
    };
    state.players.push(player);
    state.lastActivityAt = Date.now();
    return player;
  }

  /**
   * Take a player out of a game.
   *
   * Dropping out is final — there is no seat to come back to, because rejoining
   * a game in progress isn't allowed. Their cards go back to the discard pile
   * so they stay in circulation, and play carries on as long as two players
   * remain.
   */
  removePlayer(state: GameState, playerId: string): void {
    const index = state.players.findIndex((p) => p.id === playerId);
    if (index === -1) return;

    // The result is already on everyone's screen; taking a name out of the
    // standings now would rewrite what they are looking at. Mark them absent
    // all the same, so a finished public room whose players have all closed
    // their tabs stops being listed.
    if (state.phase === GamePhase.Finished) {
      state.players[index]!.connected = false;
      state.lastActivityAt = Date.now();
      return;
    }

    if (state.phase === GamePhase.Waiting) {
      state.players.splice(index, 1);
      state.lastActivityAt = Date.now();
      return;
    }

    const player = state.players[index]!;

    // Settle whatever the table was waiting on them for while they are still
    // in the roster — handlePlayerLeft looks players up by id, pays what they
    // owe out of what they were holding, hands the turn on if it was theirs,
    // and ends the game outright when it leaves one player standing.
    player.connected = false;
    this.handlePlayerLeft(state, player);

    // Only then take them out for good. Dropping out is final, so they leave
    // the roster rather than lingering as an empty seat, which also keeps them
    // off the final standings.
    state.players.splice(index, 1);
    this.discardHoldings(state, player);
    this.forgetPlayerReferences(state, playerId);

    // Everyone after them shifted down one, so the pointer has to move with
    // them to stay on the same player. handlePlayerLeft has already handed the
    // turn on if it was theirs — starting one here would deal a second hand.
    if (index < state.currentPlayerIndex) state.currentPlayerIndex--;
    state.currentPlayerIndex = state.players.length
      ? state.currentPlayerIndex % state.players.length
      : 0;

    // handlePlayerLeft ends the game when one player is left standing, but it
    // counts connected players; a table can also fall below the minimum by
    // seats being swept after a restart, with nobody connected to count.
    if (state.phase === GamePhase.Playing && state.players.length < MIN_PLAYERS) {
      state.phase = GamePhase.Finished;
      state.winner = state.players[0]?.id ?? null;
      state.turn = null;
    }
    state.lastActivityAt = Date.now();
  }

  /** Return everything a departing player was holding to the discard pile. */
  private discardHoldings(state: GameState, player: Player): void {
    state.discardPile.push(...player.hand, ...player.bank);
    for (const set of player.properties) {
      state.discardPile.push(...set.cards);
      if (set.house) state.discardPile.push(set.house);
      if (set.hotel) state.discardPile.push(set.hotel);
    }
    player.hand = [];
    player.bank = [];
    player.properties = [];
  }

  /**
   * Drop what is left pointing at a player who has gone, so nothing references
   * a seat that no longer exists. handlePlayerLeft has already settled their
   * obligations by this point; this only clears the leftovers.
   */
  private forgetPlayerReferences(state: GameState, playerId: string): void {
    const turn = state.turn;
    if (!turn) return;

    if (turn.pendingWildcardAssignments) {
      turn.pendingWildcardAssignments = turn.pendingWildcardAssignments.filter(
        (a) => a.playerId !== playerId,
      );
    }
    if (turn.pendingWildcardAssignment?.playerId === playerId) {
      turn.pendingWildcardAssignment = null;
    }

    const action = turn.pendingAction;
    if (!action) return;

    // Whoever played the card has gone; the action goes with them.
    if (action.sourcePlayerId === playerId) {
      turn.pendingAction = null;
      turn.phase = TurnPhase.Play;
      return;
    }

    const chain = action.justSayNoChain;
    if (
      chain &&
      (chain.targetPlayerId === playerId ||
        chain.initiatorTargetId === playerId)
    ) {
      action.justSayNoChain = undefined;
    }

    // Somebody who has left owes nothing, and an unanswered seat that no
    // longer exists would hold the action open for good.
    action.targetPlayerIds = action.targetPlayerIds.filter(
      (id) => id !== playerId,
    );

    this.tryResolveAction(state);
  }

  /**
   * Unblock a game someone just walked out of. The table keeps playing as
   * long as two are left; below that there's nobody to play against, so the
   * last one standing wins. Anything the game was waiting on the leaver for
   * — their turn, a response they owe — is settled here, because no socket
   * is ever going to send it.
   */
  private handlePlayerLeft(state: GameState, player: Player): void {
    const remaining = state.players.filter((p) => p.connected);
    if (remaining.length <= 1) {
      state.phase = GamePhase.Finished;
      state.winner = remaining[0]?.id ?? null;
      state.turn = null;
      return;
    }

    const turn = state.turn;
    if (!turn) return;

    // A wildcard they were handed still blocks the turn until it's placed.
    for (const assignment of [...(turn.pendingWildcardAssignments ?? [])]) {
      if (assignment.playerId !== player.id) continue;
      try {
        this.assignReceivedWildcard(
          state,
          assignment.playerId,
          assignment.cardId,
          assignment.availableColors[0]!,
        );
      } catch {}
    }

    // "Waiting for responses..." never clears on its own if one of the
    // players being waited on has gone.
    const action = state.turn?.pendingAction;
    // Their side of a Just Say No chain goes with them; what is left of it
    // would be waiting on a reply nobody can send.
    if (
      action?.justSayNoChain &&
      (action.sourcePlayerId === player.id ||
        action.justSayNoChain.targetPlayerId === player.id ||
        action.justSayNoChain.initiatorTargetId === player.id)
    ) {
      action.justSayNoChain = undefined;
    }
    if (
      action &&
      action.targetPlayerIds.includes(player.id) &&
      !action.respondedPlayerIds.includes(player.id)
    ) {
      try {
        this.autoRespondFor(state, action, player.id);
      } catch {
        action.respondedPlayerIds.push(player.id);
        if (state.turn) this.tryResolveAction(state);
      }
    }

    // Their own turn can't end itself — the timeout path only fires for
    // games with a turn timer, so without this an untimed game hangs.
    if (state.turn?.playerId === player.id) {
      state.turn.pendingAction = null;
      state.turn.pendingWildcardAssignments = [];
      state.turn.pendingWildcardAssignment = null;
      state.turn.phase = TurnPhase.Play;
      this.advanceTurn(state);
    }
  }

  /**
   * Settle one target's outstanding response with a sensible default: pay up
   * if they owe money, otherwise just take the hit.
   */
  private autoRespondFor(
    state: GameState,
    action: PendingAction,
    targetId: string,
  ): void {
    if (
      action.type === "rent" ||
      action.type === "debtCollector" ||
      action.type === "birthday"
    ) {
      const target = this.getPlayer(state, targetId);
      const cardsToPay: string[] = [];
      let paid = 0;

      // Bank first, then properties if the bank doesn't cover it.
      for (const card of target.bank) {
        if (paid >= action.amount!) break;
        cardsToPay.push(card.id);
        paid += card.value;
      }
      if (paid < action.amount!) {
        for (const set of target.properties) {
          for (const card of set.cards) {
            if (paid >= action.amount!) break;
            cardsToPay.push(card.id);
            paid += card.value;
          }
        }
      }

      try {
        this.respondPayWithCards(state, targetId, cardsToPay);
        return;
      } catch {
        // Payment couldn't be made — fall through and accept so the table
        // isn't stuck on a debt that can't be settled.
      }
    }

    this.respondAcceptAction(state, targetId, true);
  }

  startGame(state: GameState): void {
    if (state.phase !== GamePhase.Waiting) {
      throw new Error("Game already started");
    }
    if (state.players.length < MIN_PLAYERS) {
      throw new Error(`Need at least ${MIN_PLAYERS} players`);
    }

    state.deck = shuffleDeck(createDeck(state.settings.deckCount ?? 1));
    state.phase = GamePhase.Playing;

    for (const player of state.players) {
      player.hand = state.deck.splice(0, 5);
    }

    this.startTurn(state);
    state.startedAt = Date.now();
    state.lastActivityAt = Date.now();
  }

  /**
   * `presentIds` are the players whose screen is still open. A player who
   * resigned is marked not-connected but keeps watching the end screen, and
   * is as present as anyone: they get their seat back for what comes next.
   * Only a finished game's end screen does this; a seat left in any other
   * phase stays as it is.
   */
  private reseatPresent(state: GameState, presentIds?: ReadonlySet<string>) {
    if (!presentIds || state.phase !== GamePhase.Finished) return;
    for (const player of state.players) {
      if (!player.isBot && presentIds.has(player.id)) player.connected = true;
    }
  }

  rematchGame(state: GameState, presentIds?: ReadonlySet<string>): void {
    this.reseatPresent(state, presentIds);

    // Remember the winner to make them go first
    const previousWinner = state.winner;

    state.deck = shuffleDeck(createDeck(state.settings.deckCount ?? 1));
    state.discardPile = [];

    // Set the starting player to the previous winner
    if (previousWinner) {
      const winnerIndex = state.players.findIndex(
        (p) => p.id === previousWinner,
      );
      state.currentPlayerIndex = winnerIndex >= 0 ? winnerIndex : 0;
    } else {
      state.currentPlayerIndex = 0;
    }

    state.phase = GamePhase.Playing;
    state.turn = null;
    state.winner = null;
    state.gameEndedBroadcasted = false;
    this.rematchedAt.set(state, Date.now());

    // Players who left stay listed as disconnected so they can reclaim their
    // seat by name — but they must NOT be marked connected here, or the
    // rematch will sit waiting on a turn nobody can take.
    for (const player of state.players) {
      player.hand = [];
      player.bank = [];
      player.properties = [];
    }

    for (const player of state.players) {
      player.hand = state.deck.splice(0, 5);
    }

    this.startTurn(state);
    state.startedAt = Date.now();
    state.lastActivityAt = Date.now();
  }

  returnToLobby(state: GameState, presentIds?: ReadonlySet<string>): void {
    this.reseatPresent(state, presentIds);

    state.phase = GamePhase.Waiting;
    state.deck = [];
    state.discardPile = [];
    state.turn = null;
    state.winner = null;
    state.gameEndedBroadcasted = false;
    state.currentPlayerIndex = 0;

    // Back in a lobby, anyone who left is just gone — they can walk back in
    // through the normal join path. Keeping them would show phantom seats
    // and count toward the player cap.
    state.players = state.players.filter((p) => p.connected);

    for (const player of state.players) {
      player.hand = [];
      player.bank = [];
      player.properties = [];
    }

    state.lastActivityAt = Date.now();
  }

  // -- Turn management --

  private startTurn(state: GameState, skipped = 0): void {
    const player = state.players[state.currentPlayerIndex]!;

    // Skip disconnected players. Once we've been all the way around the
    // table there's nobody left to hand the turn to, so stop rather than
    // recursing until the stack blows.
    if (!player.connected) {
      if (skipped >= state.players.length - 1) {
        state.turn = null;
        return;
      }
      state.currentPlayerIndex =
        (state.currentPlayerIndex + 1) % state.players.length;
      this.startTurn(state, skipped + 1);
      return;
    }

    const drawCount = player.hand.length === 0 ? 5 : state.settings.drawCardsPerTurn;
    this.drawCards(state, player, drawCount);

    state.turn = {
      playerId: player.id,
      cardsPlayed: 0,
      phase: TurnPhase.Play,
      pendingAction: null,
      pendingWildcardAssignments: [],
      pendingWildcardAssignment: null,
      rentMultiplier: 1,
      expiresAt:
        state.settings.turnTimer > 0
          ? Date.now() + state.settings.turnTimer * 1000
          : null,
      pausedTimeLeft: null,
      responseExpiresAt: null,
    };
    state.lastActivityAt = Date.now();
  }

  private drawCards(state: GameState, player: Player, count: number): void {
    for (let i = 0; i < count; i++) {
      if (state.deck.length === 0) {
        if (state.discardPile.length === 0) break;
        state.deck = shuffleDeck(state.discardPile);
        state.discardPile = [];
      }
      const card = state.deck.pop();
      if (card) player.hand.push(card);
    }
  }

  /**
   * Keep the turn in step with who is actually at the table.
   *
   * A game nobody is connected to is suspended, not abandoned. This matters
   * because a restart marks every seat absent at once — that is the server
   * leaving, not the players — and a turn handed on while the room is empty
   * leaves the game with no turn at all, which nothing else recovers from.
   *
   * Runs every tick, so it heals a game whatever put it in that state: a timer
   * that ran out during the outage, a rematch dealt into an empty room, or the
   * last player finally reconnecting.
   */
  updateTurnForPresence(state: GameState): boolean {
    if (state.phase !== GamePhase.Playing) return false;

    const turn = state.turn;
    const anybodyHere = state.players.some((p) => p.connected);

    if (!anybodyHere) {
      // Stop the clock. Running it down with nobody able to take the turn
      // hands it to one empty seat after another until there is no turn left.
      // A turn already paused for a pending action is left to that machinery.
      if (turn && turn.expiresAt !== null) {
        turn.pausedTimeLeft = Math.max(0, turn.expiresAt - Date.now());
        turn.expiresAt = null;
        return true;
      }
      return false;
    }

    if (!turn) {
      // The game lost its turn while the room was empty. Deal a fresh one to
      // whoever is back, or the game sits in Playing forever with no way in.
      this.startTurn(state);
      return state.turn !== null;
    }

    // Somebody is back and the clock was ours to stop — start it again with
    // the time that was left, rather than expiring them on their first tick.
    if (
      turn.expiresAt === null &&
      turn.pausedTimeLeft !== null &&
      !this.isWaiting(turn)
    ) {
      turn.expiresAt = Date.now() + turn.pausedTimeLeft;
      turn.pausedTimeLeft = null;
      return true;
    }

    return false;
  }

  /**
   * Put right a turn that is waiting on something that can no longer happen:
   * an action nobody is left to answer, a wildcard for a seat or a card that
   * is gone, a turn marked as waiting with nothing to wait for. Whatever put
   * the game there, the table must not stay stuck, so this runs every tick
   * and when someone comes back. Returns true when it changed anything.
   */
  healTurn(state: GameState): boolean {
    if (state.phase !== GamePhase.Playing) return false;
    const turn = state.turn;
    if (!turn) return false;
    let changed = false;

    // A room saved before there was a list holds the one assignment alone.
    if (
      !turn.pendingWildcardAssignments?.length &&
      turn.pendingWildcardAssignment
    ) {
      turn.pendingWildcardAssignments = [turn.pendingWildcardAssignment];
      changed = true;
    }

    // Wildcards waiting on seats or cards that are gone can never be placed.
    const listed = turn.pendingWildcardAssignments ?? [];
    const live = listed.filter((a) => {
      const owner = state.players.find((p) => p.id === a.playerId);
      return !!owner && this.findPropertyOnTable(owner, a.cardId) !== null;
    });
    if (live.length !== listed.length) {
      turn.pendingWildcardAssignments = live;
      changed = true;
    }
    const first = live[0] ?? null;
    if ((turn.pendingWildcardAssignment?.cardId ?? null) !== (first?.cardId ?? null)) {
      turn.pendingWildcardAssignment = first;
      changed = true;
    }

    const action = turn.pendingAction;
    if (action) {
      const at = (id: string) => state.players.some((p) => p.id === id);
      if (!at(action.sourcePlayerId)) {
        turn.pendingAction = null;
        changed = true;
      } else {
        // A chain nobody is left to answer (the player who said no is also
        // the one it waits on, or the other side has gone).
        if (
          action.justSayNoChain &&
          !this.owingPlayerIds(action).some(at)
        ) {
          action.justSayNoChain = undefined;
          changed = true;
        }
        // Targets who are no longer at the table owe nothing.
        const present = action.targetPlayerIds.filter(at);
        if (present.length !== action.targetPlayerIds.length) {
          action.targetPlayerIds = present;
          changed = true;
        }
        if (
          !action.justSayNoChain &&
          action.targetPlayerIds.every((id) =>
            action.respondedPlayerIds.includes(id),
          )
        ) {
          this.tryResolveAction(state);
          changed = true;
        }
      }
    }
    if (state.turn !== turn) return true;

    const waiting = this.isWaiting(turn);
    if (!waiting && turn.phase === TurnPhase.ActionPending) {
      turn.phase = TurnPhase.Play;
      this.resumeTurnClock(state, turn);
      changed = true;
    } else if (waiting && turn.phase === TurnPhase.Play) {
      turn.phase = TurnPhase.ActionPending;
      this.waitOnOthers(state);
      changed = true;
    }
    // A room saved before the answer had a deadline has none; give it one.
    if (
      turn.phase === TurnPhase.ActionPending &&
      state.settings.turnTimer > 0 &&
      turn.responseExpiresAt == null
    ) {
      this.waitOnOthers(state);
      changed = true;
    }
    // Every play used and nothing left to wait for: the turn is over. It
    // normally ends the moment the last play lands; this catches a turn that
    // was left open by anything that did not.
    if (turn.phase === TurnPhase.Play) {
      this.tryAutoEndTurn(state);
      if (state.turn !== turn) changed = true;
    }
    return changed;
  }

  handleTurnTimeout(state: GameState): boolean {
    if (state.phase !== GamePhase.Playing || !state.turn) return false;

    const now = Date.now();

    // Watchdog: if a bot's turn has been inactive for 30+ seconds,
    // force-advance regardless of turn timer settings. This prevents
    // bot turns from getting permanently stuck due to edge cases in
    // action resolution or Just Say No chains. A bot that is waiting for a
    // person to answer is not stuck, though: the watchdog must not answer for
    // someone who is still at the table and deciding (it used to, and a rent
    // went unpaid because its payer took half a minute to count out the money).
    const BOT_WATCHDOG_MS = 30_000;
    const currentPlayer = state.players[state.currentPlayerIndex];
    if (
      currentPlayer?.isBot &&
      now - state.lastActivityAt > BOT_WATCHDOG_MS &&
      !this.waitingOnConnectedHuman(state)
    ) {
      // Unsticking the turn can also *end* it: resolving the last pending
      // response auto-ends the turn, and advanceTurn/startTurn assign a
      // brand new object to state.turn (or checkWin nulls it outright).
      // Hold the turn we set out to unstick so we can tell "already
      // advanced" apart from "still stuck" instead of reading through a
      // stale reference.
      const stuckTurn = state.turn;

      this.settleWaiting(state, () => true);

      // The turn resolved itself and moved on — nothing left to force.
      if (state.turn !== stuckTurn) return true;

      // Force advance if still stuck
      if (stuckTurn.playerId === currentPlayer.id) {
        stuckTurn.pendingAction = null;
        stuckTurn.pendingWildcardAssignments = [];
        stuckTurn.pendingWildcardAssignment = null;
        stuckTurn.phase = TurnPhase.Play as any;
        this.advanceTurn(state);
        return true;
      }
    }

    // Re-read: the watchdog above may have replaced or cleared state.turn.
    const turn = state.turn;
    if (!turn) return false;

    // The turn waits on other players with its own clock stopped, so the
    // answer has a deadline of its own. Without one, a player who put their
    // phone down mid-rent holds the whole table for as long as their socket
    // stays open.
    if (
      turn.phase === TurnPhase.ActionPending &&
      turn.responseExpiresAt != null &&
      now >= turn.responseExpiresAt
    ) {
      this.settleWaiting(state, () => true);
      // Anything that would not settle gets another window rather than being
      // retried every second.
      if (state.turn === turn && this.isWaiting(turn)) {
        turn.responseExpiresAt = now + this.responseWindowMs(state);
      }
      return true;
    }

    if (!turn.expiresAt || now < turn.expiresAt) return false;

    let changed = false;

    if (turn.phase === TurnPhase.Play) {
      const player = this.getPlayer(state, turn.playerId);
      const maxHand = state.settings.maxHandSize;

      // Auto-discard if over limit
      if (maxHand !== 999 && player.hand.length > maxHand) {
        const excess = player.hand.length - maxHand;
        const toDiscard = player.hand.slice(0, excess);
        this.discardCards(
          state,
          player.id,
          toDiscard.map((c) => c.id),
        );
      }

      this.advanceTurn(state);
      changed = true;
    }

    return changed;
  }

  // -- Waiting on other players --

  /** Who a pending action is waiting on right now: during a Just Say No chain, the side that did not just say no. */
  private owingPlayerIds(action: PendingAction): string[] {
    const chain = action.justSayNoChain;
    if (chain) {
      return [
        ...new Set([action.sourcePlayerId, chain.initiatorTargetId]),
      ].filter((id) => id !== chain.targetPlayerId);
    }
    return action.targetPlayerIds.filter(
      (id) => !action.respondedPlayerIds.includes(id),
    );
  }

  /** Whether the turn is held up by an answer (an action, a wildcard to place). */
  private isWaiting(turn: TurnState): boolean {
    return (
      !!turn.pendingAction ||
      (turn.pendingWildcardAssignments?.length ?? 0) > 0 ||
      !!turn.pendingWildcardAssignment
    );
  }

  /** True when what the table is waiting on is still up to someone at their screen. */
  private waitingOnConnectedHuman(state: GameState): boolean {
    const turn = state.turn;
    if (!turn) return false;
    const owing = [
      ...(turn.pendingAction ? this.owingPlayerIds(turn.pendingAction) : []),
      ...(turn.pendingWildcardAssignments ?? []).map((a) => a.playerId),
    ];
    return owing.some((id) => {
      const p = state.players.find((x) => x.id === id);
      return !!p && p.connected && !p.isBot;
    });
  }

  private responseWindowMs(state: GameState): number {
    return Math.max(state.settings.turnTimer * 1000, MIN_RESPONSE_MS);
  }

  /**
   * The turn is about to wait on other players. Its own clock stops, and a
   * deadline for their answer starts (in a room with a turn timer).
   */
  private waitOnOthers(state: GameState): void {
    const turn = state.turn;
    if (!turn || state.settings.turnTimer <= 0) return;
    if (turn.expiresAt) {
      turn.pausedTimeLeft = Math.max(0, turn.expiresAt - Date.now());
      turn.expiresAt = null;
    }
    turn.responseExpiresAt = Date.now() + this.responseWindowMs(state);
  }

  /** The wait is over: the turn clock carries on from where it stopped. */
  private resumeTurnClock(state: GameState, turn: TurnState): void {
    turn.responseExpiresAt = null;
    if (state.settings.turnTimer > 0 && turn.pausedTimeLeft !== null) {
      turn.expiresAt = Date.now() + turn.pausedTimeLeft;
      turn.pausedTimeLeft = null;
    }
  }

  /**
   * Answer for the seats the table is waiting on, so it can carry on: pay what
   * can be paid, accept what cannot, place wildcards in the first colour that
   * fits. canAnswerFor says which seats may be answered for (a bot that lost
   * its thread; any seat once its time to answer ran out).
   */
  private settleWaiting(
    state: GameState,
    canAnswerFor: (player: Player | undefined) => boolean,
  ): void {
    const turn = state.turn;
    if (!turn) return;

    for (let guard = 0; guard < 32; guard++) {
      if (state.turn !== turn || state.phase !== GamePhase.Playing) return;
      const action = turn.pendingAction;
      if (!action) break;
      const id = this.owingPlayerIds(action).find((pid) =>
        canAnswerFor(state.players.find((p) => p.id === pid)),
      );
      if (id === undefined) break;
      try {
        if (action.justSayNoChain) {
          this.respondAcceptAction(state, id, true);
        } else {
          this.autoRespondFor(state, action, id);
        }
      } catch {
        // It will not be answered; do not wait on it either.
        if (action.justSayNoChain) {
          action.justSayNoChain = undefined;
        } else if (!action.respondedPlayerIds.includes(id)) {
          action.respondedPlayerIds.push(id);
        }
        if (state.turn === turn) this.tryResolveAction(state);
      }
    }

    for (let guard = 0; guard < 32; guard++) {
      if (state.turn !== turn || state.phase !== GamePhase.Playing) return;
      if (turn.pendingAction) return; // still waiting on someone we may not answer for
      const assignment = turn.pendingWildcardAssignments?.find((a) =>
        canAnswerFor(state.players.find((p) => p.id === a.playerId)),
      );
      if (!assignment) return;
      try {
        this.assignReceivedWildcard(
          state,
          assignment.playerId,
          assignment.cardId,
          assignment.availableColors[0]!,
        );
      } catch {
        // Nothing to place any more; stop asking for it.
        turn.pendingWildcardAssignments = (
          turn.pendingWildcardAssignments ?? []
        ).filter((a) => a !== assignment);
        turn.pendingWildcardAssignment =
          turn.pendingWildcardAssignments[0] ?? null;
      }
    }
  }

  endTurn(state: GameState, playerId: string): void {
    this.assertCurrentPlayer(state, playerId);
    const turn = this.getTurn(state);
    if (turn.phase === TurnPhase.ActionPending) {
      throw new Error("Cannot end turn while an action is pending");
    }

    const player = this.getPlayer(state, playerId);
    const maxHand = state.settings.maxHandSize;
    // Skip hand size check if unlimited (999 = unlimited)
    if (maxHand !== 999 && player.hand.length > maxHand) {
      throw new Error(`Must discard down to ${maxHand} cards first`);
    }

    this.advanceTurn(state);
  }

  private advanceTurn(state: GameState): void {
    this.noteTurnEnd(state);
    state.currentPlayerIndex =
      (state.currentPlayerIndex + 1) % state.players.length;
    this.startTurn(state);
  }

  /**
   * Discard down to the hand limit, and no further. The hand limit is the only
   * reason to discard, so a request that goes past it (a second tap on a hand
   * that is already down to the limit) is refused whole rather than quietly
   * throwing good cards away. Checked before anything is touched.
   */
  discardCards(state: GameState, playerId: string, cardIds: string[]): void {
    this.assertCurrentPlayer(state, playerId);
    const turn = this.getTurn(state);
    if (turn.phase === TurnPhase.ActionPending) {
      throw new Error("Must resolve pending action first");
    }
    const player = this.getPlayer(state, playerId);

    const ids = [...new Set(cardIds)];
    for (const cardId of ids) {
      if (!player.hand.some((c) => c.id === cardId)) {
        throw this.missingFromHand(state, player, cardId);
      }
    }
    const maxHand = state.settings.maxHandSize;
    const excess = maxHand === 999 ? 0 : player.hand.length - maxHand;
    if (ids.length > 0 && excess <= 0) {
      // Already down to the limit: the second tap of a discard that worked.
      throw new StaleRequestError("Your hand is already within the limit");
    }
    if (ids.length > excess) {
      throw new Error(`You only have to discard down to ${maxHand} cards`);
    }

    for (const cardId of ids) {
      const idx = player.hand.findIndex((c) => c.id === cardId);
      const [card] = player.hand.splice(idx, 1);
      state.discardPile.push(card!);
    }
    state.lastActivityAt = Date.now();
  }

  // -- Playing cards --

  playCardToBank(state: GameState, playerId: string, cardId: string): void {
    this.assertCurrentPlayer(state, playerId);
    this.assertCanPlay(state);

    const player = this.getPlayer(state, playerId);
    const card = player.hand.find((c) => c.id === cardId);
    if (!card) throw this.missingFromHand(state, player, cardId);

    if (card.type === CardType.Property) {
      throw new Error("Property cards cannot be placed in the bank");
    }

    this.removeFromHand(player, cardId);
    player.bank.push(card);
    this.incrementPlays(state);
    this.checkWin(state, player);
    // A bank that completes the win ends the game; don't hand the turn on from
    // a finished one.
    if (state.phase === GamePhase.Playing) this.tryAutoEndTurn(state);
    state.lastActivityAt = Date.now();
  }

  playCardToProperty(
    state: GameState,
    playerId: string,
    cardId: string,
    asColor: PropertyColor | null,
    groupWithUnassigned?: boolean,
    createNewSet?: boolean,
  ): void {
    this.assertCurrentPlayer(state, playerId);
    this.assertCanPlay(state);

    const player = this.getPlayer(state, playerId);
    const card = player.hand.find((c) => c.id === cardId);
    if (!card) throw this.missingFromHand(state, player, cardId);

    if (
      card.type !== CardType.Property &&
      card.type !== CardType.PropertyWildcard
    ) {
      throw new Error("Only property cards can be played to the property area");
    }

    // Validate color BEFORE removing from hand so the card isn't lost on error
    if (asColor !== null && asColor !== PropertyColor.Unassigned) {
      if (card.colors && !card.colors.includes(asColor)) {
        throw new Error(`Card cannot be played as ${asColor}`);
      }
    } else {
      // Null/Unassigned color only allowed for multi-color wildcards (more than 2 colors)
      if (card.type !== CardType.PropertyWildcard) {
        throw new Error("Only wildcards can be played without a color");
      }
      if (!card.colors || card.colors.length <= 2) {
        throw new Error(
          "Only multi-color wildcards can be placed in unassigned stack",
        );
      }
      if (state.settings.wildcardFlipCountsAsMove) {
        throw new Error(
          "Rainbow sets are disabled when wildcard flips count as moves",
        );
      }
    }

    this.removeFromHand(player, cardId);

    this.addPropertyToPlayer(
      player,
      card,
      asColor,
      groupWithUnassigned,
      createNewSet,
    );
    this.incrementPlays(state);
    this.checkWin(state, player);
    this.tryAutoEndTurn(state);
    state.lastActivityAt = Date.now();
  }

  playActionCard(
    state: GameState,
    playerId: string,
    payload: PlayActionPayload,
  ): void {
    this.assertCurrentPlayer(state, playerId);

    // Every card, Double the Rent included, is a play: it needs one left and
    // nothing waiting on an answer.
    this.assertCanPlay(state);

    const player = this.getPlayer(state, playerId);
    const card = player.hand.find((c) => c.id === payload.cardId);
    if (!card) throw this.missingFromHand(state, player, payload.cardId);

    // Validate card type BEFORE removing from hand so the card isn't
    // lost if the type doesn't match or a downstream check fails.
    const expectedType: Record<string, CardType> = {
      passGo: CardType.PassGo,
      slyDeal: CardType.SlyDeal,
      forceDeal: CardType.ForceDeal,
      dealBreaker: CardType.DealBreaker,
      debtCollector: CardType.DebtCollector,
      birthday: CardType.Birthday,
      rentDual: CardType.RentDual,
      rentWild: CardType.RentWild,
      doubleTheRent: CardType.DoubleTheRent,
      house: CardType.House,
      hotel: CardType.Hotel,
    };
    const expected = expectedType[payload.action];
    if (!expected) throw new Error("Unknown action");
    this.assertCardType(card, expected);

    // Pre-validate action-specific conditions BEFORE removing from hand
    // so the card isn't lost if a downstream check fails.
    if (payload.action === "rentDual") {
      if (!card.colors?.includes(payload.color)) {
        throw new Error("Rent card does not match that color");
      }
      if (this.calculateRent(player, payload.color) === 0) {
        throw new Error("You have no properties of that color");
      }
    }

    if (payload.action === "rentWild") {
      if (this.calculateRent(player, payload.color) === 0) {
        throw new Error("You have no properties of that color");
      }
    }

    // Whoever an action is aimed at has to be somebody else at the table. A
    // target that is yourself, or nobody, would leave a question that no
    // screen shows to anybody, and the turn waiting on it for good.
    if (
      payload.action === "rentWild" ||
      payload.action === "debtCollector" ||
      payload.action === "slyDeal" ||
      payload.action === "forceDeal" ||
      payload.action === "dealBreaker"
    ) {
      this.assertValidTarget(state, player, payload.targetPlayerId);
    }

    if (payload.action === "slyDeal") {
      const target = this.getPlayer(state, payload.targetPlayerId);
      // Checked now, because by the time the target answers it is too late to
      // refuse: a card that cannot be taken would make their answer fail for good.
      if (!this.findPropertyOnTable(target, payload.targetCardId)) {
        throw new Error("Target card not found on table");
      }
      if (this.isCardInCompleteSet(target, payload.targetCardId)) {
        throw new Error("Cannot steal from a complete set");
      }
    }

    if (payload.action === "forceDeal") {
      const target = this.getPlayer(state, payload.targetPlayerId);
      const myCard = this.findPropertyOnTable(player, payload.myCardId);
      if (!myCard) throw new Error("Your card not found on table");
      if (this.isCardInCompleteSet(player, payload.myCardId)) {
        throw new Error("Cannot trade from a complete set");
      }
      const targetCard = this.findPropertyOnTable(target, payload.targetCardId);
      if (!targetCard) throw new Error("Target card not found on table");
      if (this.isCardInCompleteSet(target, payload.targetCardId)) {
        throw new Error("Cannot take from a complete set");
      }
    }

    if (payload.action === "dealBreaker") {
      const target = this.getPlayer(state, payload.targetPlayerId);
      const set = target.properties.find(
        (s) => s.color === payload.targetSetColor && isSetComplete(s),
      );
      if (!set) {
        throw new Error("Target does not have a complete set of that color");
      }
    }

    if (payload.action === "house" || payload.action === "hotel") {
      const setColor = payload.setColor;
      if (
        setColor === PropertyColor.Railroad ||
        setColor === PropertyColor.Utility
      ) {
        throw new Error(
          `Cannot place ${payload.action === "house" ? "houses" : "hotels"} on Railroad or Utility`,
        );
      }
      const set = player.properties.find(
        (s) => s.color === setColor && isSetComplete(s),
      );
      if (!set) throw new Error("Set is not complete");
      if (payload.action === "house") {
        if (set.house) throw new Error("Set already has a house");
      } else {
        if (state.settings.requireHouseBeforeHotel && !set.house)
          throw new Error("Must have a house before placing a hotel");
        if (set.hotel) throw new Error("Set already has a hotel");
      }
    }

    this.removeFromHand(player, payload.cardId);

    switch (payload.action) {
      case "passGo":
        state.discardPile.push(card);
        this.drawCards(state, player, 2);
        this.incrementPlays(state);
        break;

      case "slyDeal":
        this.executeSlyDeal(
          state,
          player,
          card,
          payload.targetPlayerId,
          payload.targetCardId,
        );
        break;

      case "forceDeal":
        this.executeForceDeal(
          state,
          player,
          card,
          payload.myCardId,
          payload.targetPlayerId,
          payload.targetCardId,
        );
        break;

      case "dealBreaker":
        this.executeDealBreaker(
          state,
          player,
          card,
          payload.targetPlayerId,
          payload.targetSetColor,
        );
        break;

      case "debtCollector":
        this.executeDebtCollector(state, player, card, payload.targetPlayerId);
        break;

      case "birthday":
        this.executeBirthday(state, player, card);
        break;

      case "rentDual":
        this.executeRentDual(state, player, card, payload.color);
        break;

      case "rentWild":
        this.executeRentWild(
          state,
          player,
          card,
          payload.color,
          payload.targetPlayerId,
        );
        break;

      case "doubleTheRent":
        this.executeDoubleTheRent(state, player, card);
        break;

      case "house":
        this.executeHouse(state, player, card, payload.setColor);
        break;

      case "hotel":
        this.executeHotel(state, player, card, payload.setColor);
        break;

      default:
        throw new Error("Unknown action");
    }

    this.tryAutoEndTurn(state);
    state.lastActivityAt = Date.now();
  }

  // -- Action implementations --

  private executeSlyDeal(
    state: GameState,
    player: Player,
    card: Card,
    targetPlayerId: string,
    targetCardId: string,
  ): void {
    const target = this.getPlayer(state, targetPlayerId);
    this.setPendingAction(state, card, {
      type: "slyDeal",
      sourcePlayerId: player.id,
      targetPlayerIds: [targetPlayerId],
      respondedPlayerIds: [],
      selectedCards: { targetCardId },
    });
  }

  private executeForceDeal(
    state: GameState,
    player: Player,
    card: Card,
    myCardId: string,
    targetPlayerId: string,
    targetCardId: string,
  ): void {
    const target = this.getPlayer(state, targetPlayerId);

    const myCard = this.findPropertyOnTable(player, myCardId);
    if (!myCard) throw new Error("Your card not found on table");
    if (this.isCardInCompleteSet(player, myCardId)) {
      throw new Error("Cannot trade from a complete set");
    }

    const targetCard = this.findPropertyOnTable(target, targetCardId);
    if (!targetCard) throw new Error("Target card not found on table");
    if (this.isCardInCompleteSet(target, targetCardId)) {
      throw new Error("Cannot take from a complete set");
    }

    this.setPendingAction(state, card, {
      type: "forceDeal",
      sourcePlayerId: player.id,
      targetPlayerIds: [targetPlayerId],
      respondedPlayerIds: [],
      selectedCards: { sourceCardId: myCardId, targetCardId },
    });
  }

  private executeDealBreaker(
    state: GameState,
    player: Player,
    card: Card,
    targetPlayerId: string,
    targetSetColor: PropertyColor,
  ): void {
    const target = this.getPlayer(state, targetPlayerId);
    const set = target.properties.find(
      (s) => s.color === targetSetColor && isSetComplete(s),
    );
    if (!set)
      throw new Error("Target does not have a complete set of that color");

    this.setPendingAction(state, card, {
      type: "dealBreaker",
      sourcePlayerId: player.id,
      targetPlayerIds: [targetPlayerId],
      respondedPlayerIds: [],
      selectedCards: { targetSetColor },
    });
  }

  private executeDebtCollector(
    state: GameState,
    player: Player,
    card: Card,
    targetPlayerId: string,
  ): void {
    this.setPendingAction(state, card, {
      type: "debtCollector",
      sourcePlayerId: player.id,
      targetPlayerIds: [targetPlayerId],
      respondedPlayerIds: [],
      amount: 5,
    });
  }

  private executeBirthday(state: GameState, player: Player, card: Card): void {
    const targetIds = state.players
      .filter((p) => p.id !== player.id && p.connected)
      .map((p) => p.id);

    this.setPendingAction(state, card, {
      type: "birthday",
      sourcePlayerId: player.id,
      targetPlayerIds: targetIds,
      respondedPlayerIds: [],
      amount: 2,
    });
  }

  private executeRentDual(
    state: GameState,
    player: Player,
    card: Card,
    color: PropertyColor,
  ): void {
    if (!card.colors?.includes(color)) {
      throw new Error("Rent card does not match that color");
    }

    const rentAmount = this.calculateRent(player, color);
    if (rentAmount === 0)
      throw new Error("You have no properties of that color");

    const targetIds = state.players
      .filter((p) => p.id !== player.id && p.connected)
      .map((p) => p.id);

    const turn = this.getTurn(state);
    const finalRent = rentAmount * turn.rentMultiplier;
    // The multiplier is spent on this rent, whoever it ends up charging.
    turn.rentMultiplier = 1;

    this.setPendingAction(state, card, {
      type: "rent",
      sourcePlayerId: player.id,
      targetPlayerIds: targetIds,
      respondedPlayerIds: [],
      amount: finalRent,
    });
  }

  private executeRentWild(
    state: GameState,
    player: Player,
    card: Card,
    color: PropertyColor,
    targetPlayerId: string,
  ): void {
    const rentAmount = this.calculateRent(player, color);
    if (rentAmount === 0)
      throw new Error("You have no properties of that color");

    const turn = this.getTurn(state);
    const finalRent = rentAmount * turn.rentMultiplier;
    // The multiplier is spent on this rent, whoever it ends up charging.
    turn.rentMultiplier = 1;

    this.setPendingAction(state, card, {
      type: "rent",
      sourcePlayerId: player.id,
      targetPlayerIds: [targetPlayerId],
      respondedPlayerIds: [],
      amount: finalRent,
    });
  }

  private executeDoubleTheRent(
    state: GameState,
    player: Player,
    card: Card,
  ): void {
    const turn = this.getTurn(state);

    // Double the rent multiplier (can stack: 1 -> 2 -> 4)
    turn.rentMultiplier *= 2;

    state.discardPile.push(card);
    this.incrementPlays(state);
  }

  private executeHouse(
    state: GameState,
    player: Player,
    card: Card,
    setColor: PropertyColor,
  ): void {
    if (
      setColor === PropertyColor.Railroad ||
      setColor === PropertyColor.Utility
    ) {
      throw new Error("Cannot place houses on Railroad or Utility");
    }

    const set = player.properties.find(
      (s) => s.color === setColor && isSetComplete(s),
    );
    if (!set) throw new Error("Set is not complete");
    if (set.house) throw new Error("Set already has a house");

    set.house = card;
    this.incrementPlays(state);
  }

  private executeHotel(
    state: GameState,
    player: Player,
    card: Card,
    setColor: PropertyColor,
  ): void {
    if (
      setColor === PropertyColor.Railroad ||
      setColor === PropertyColor.Utility
    ) {
      throw new Error("Cannot place hotels on Railroad or Utility");
    }

    const set = player.properties.find(
      (s) => s.color === setColor && isSetComplete(s),
    );
    if (!set) throw new Error("Set is not complete");
    if (state.settings.requireHouseBeforeHotel && !set.house) throw new Error("Must have a house before placing a hotel");
    if (set.hotel) throw new Error("Set already has a hotel");

    set.hotel = card;
    this.incrementPlays(state);
  }

  // -- Pending action responses --

  /**
   * Refuse a request that answers something other than what is waiting now.
   * `ref` is what the sender's screen showed; a mismatch means the table moved
   * on while the reply was in flight (see ActionRef), so the reply is late.
   */
  checkActionRef(state: GameState, ref?: ActionRef): void {
    const action = state.turn?.pendingAction;
    if (!action) throw new StaleRequestError("No pending action");
    if (!ref) return;
    if (
      ref.actionId !== undefined &&
      action.id !== undefined &&
      ref.actionId !== action.id
    ) {
      throw new StaleRequestError("That action is already settled");
    }
    if (
      ref.chainDepth !== undefined &&
      (action.justSayNoChain?.depth ?? 0) !== ref.chainDepth
    ) {
      throw new StaleRequestError("That Just Say No is already answered");
    }
  }

  respondJustSayNo(state: GameState, playerId: string): void {
    const turn = this.getTurn(state);
    const action = turn.pendingAction;
    if (!action) throw new StaleRequestError("No pending action");

    // Only somebody the action is waiting on may say no: a target who has not
    // answered, or, in a chain, whoever the last no was aimed at. Anyone else
    // saying it would leave a chain nobody can answer.
    const chain = action.justSayNoChain;
    if (chain) {
      if (playerId === chain.targetPlayerId) {
        // They said it a moment ago; this is the same tap again.
        throw new StaleRequestError("You already said no");
      }
      if (
        playerId !== action.sourcePlayerId &&
        playerId !== chain.initiatorTargetId
      ) {
        throw new Error("You are not involved in this Just Say No chain");
      }
    } else {
      if (!action.targetPlayerIds.includes(playerId)) {
        throw new Error("You are not a target of this action");
      }
      if (action.respondedPlayerIds.includes(playerId)) {
        throw new StaleRequestError("Already responded");
      }
    }

    const player = this.getPlayer(state, playerId);
    const jsnIndex = player.hand.findIndex(
      (c) => c.type === CardType.JustSayNo,
    );
    if (jsnIndex === -1) throw new Error("No Just Say No card in hand");

    const [jsnCard] = player.hand.splice(jsnIndex, 1);
    state.discardPile.push(jsnCard!);

    if (!action.justSayNoChain) {
      action.justSayNoChain = {
        targetPlayerId: playerId,
        initiatorTargetId: playerId,
        depth: 1,
      };
    } else {
      action.justSayNoChain.depth++;
      action.justSayNoChain.targetPlayerId = playerId;
    }

    // Auto-clear even-depth chains for payment actions so the client
    // goes straight to the payment card selector (which already has a
    // JSN button) instead of showing a redundant "Accept or JSN" prompt
    // first.  Even depth means the original action-source successfully
    // counter-blocked — the target's JSN was negated.
    if (
      action.justSayNoChain &&
      action.justSayNoChain.depth % 2 === 0 &&
      (action.type === "rent" ||
        action.type === "debtCollector" ||
        action.type === "birthday")
    ) {
      action.justSayNoChain = undefined;
    }

    // The question now sits with the other side; give them their time.
    if (turn.responseExpiresAt != null) {
      turn.responseExpiresAt = Date.now() + this.responseWindowMs(state);
    }
    state.lastActivityAt = Date.now();
  }

  respondAcceptAction(
    state: GameState,
    playerId: string,
    /** The server settling a seat that cannot answer for itself: skips the checks a player is held to. */
    lenient = false,
  ): void {
    const turn = this.getTurn(state);
    const action = turn.pendingAction;
    if (!action) throw new StaleRequestError("No pending action");

    if (action.justSayNoChain) {
      if (playerId === action.justSayNoChain.targetPlayerId) {
        // Their own no is waiting on the other side; a prompt that still
        // offered them an answer was out of date.
        throw new StaleRequestError(
          "Waiting for the other player to respond to your Just Say No",
        );
      }
      const isChainParticipant =
        playerId === action.sourcePlayerId ||
        playerId === action.justSayNoChain.initiatorTargetId;
      if (!isChainParticipant) {
        throw new Error("You are not involved in this Just Say No chain");
      }

      const depth = action.justSayNoChain.depth;
      if (depth % 2 === 1) {
        // Odd depth: target blocked the action, source is accepting the block
        // The target is unaffected — mark them as responded (skipped)
        const targetId = action.justSayNoChain.targetPlayerId;
        action.respondedPlayerIds.push(targetId);
        action.justSayNoChain = undefined;
        this.tryResolveAction(state);
        state.lastActivityAt = Date.now();
        return;
      } else {
        // Even depth: source counter-blocked, target is accepting that
        // their block failed — the original action goes through.
        action.justSayNoChain = undefined;

        // For payment actions (rent, debtCollector, birthday) we just
        // clear the chain.  The target is still in targetPlayerIds and
        // NOT in respondedPlayerIds, so the client will now show the
        // normal payment-selection prompt to them.
        if (
          action.type === "rent" ||
          action.type === "debtCollector" ||
          action.type === "birthday"
        ) {
          state.lastActivityAt = Date.now();
          return;
        }

        // Non-payment actions (slyDeal, forceDeal, dealBreaker) resolve
        // immediately — there's no card-selection step.
        const targetId = action.targetPlayerIds.find(
          (id) => !action.respondedPlayerIds.includes(id),
        );
        if (targetId) {
          this.resolveActionForPlayer(state, targetId);
          state.lastActivityAt = Date.now();
          return;
        }
      }
    }

    if (!lenient) {
      // Outside a chain only a target who has not answered can accept.
      if (!action.targetPlayerIds.includes(playerId)) {
        throw new Error("You are not a target of this action");
      }
      if (action.respondedPlayerIds.includes(playerId)) {
        throw new StaleRequestError("Already responded");
      }
      // Accepting is how a deal goes through; a debt is settled by paying it.
      // Letting "accept" close a payment would let whoever owes it walk away.
      if (
        this.isPayment(action) &&
        this.totalTableValue(this.getPlayer(state, playerId)) > 0
      ) {
        throw new Error("You have to pay what you owe");
      }
    }

    this.resolveActionForPlayer(state, playerId);
    state.lastActivityAt = Date.now();
  }

  private isPayment(action: PendingAction): boolean {
    return (
      action.type === "rent" ||
      action.type === "debtCollector" ||
      action.type === "birthday"
    );
  }

  /**
   * Close off one target's answer whatever it takes, so the table is never
   * left waiting on someone who cannot or will not give it: pay what can be
   * paid, otherwise just take the hit. For the server's own use (a bot that
   * failed to answer, a player who left); a player's accept is respondAcceptAction.
   */
  settleFor(state: GameState, playerId: string): void {
    const action = state.turn?.pendingAction;
    if (!action) return;
    if (action.respondedPlayerIds.includes(playerId)) return;
    if (!action.targetPlayerIds.includes(playerId)) return;
    this.autoRespondFor(state, action, playerId);
  }

  respondPayWithCards(
    state: GameState,
    payerId: string,
    cardIds: string[],
  ): void {
    const turn = this.getTurn(state);
    const action = turn.pendingAction;
    // No debt waiting means it is already paid, or settled some other way:
    // the second tap on "Pay", not a mistake.
    if (!action || !action.amount) {
      throw new StaleRequestError("No pending payment");
    }
    if (!action.targetPlayerIds.includes(payerId)) {
      throw new Error("You are not a target of this action");
    }
    if (action.respondedPlayerIds.includes(payerId)) {
      throw new StaleRequestError("Already responded");
    }
    if (action.justSayNoChain) {
      // A no is being settled; the payment prompt was out of date.
      throw new StaleRequestError("A Just Say No is being settled");
    }

    const payer = this.getPlayer(state, payerId);
    const source = this.getPlayer(state, action.sourcePlayerId);

    const totalTableBefore = this.totalTableValue(payer);

    if (cardIds.length === 0 && totalTableBefore > 0) {
      throw new Error(
        "You must pay with at least some cards if you have assets on the table",
      );
    }

    // Pre-validate: compute total payment and check all cards exist
    // BEFORE moving anything, so cards aren't lost on error
    let totalPaid = 0;
    const cardsToTransfer: Card[] = [];
    for (const cardId of cardIds) {
      const card = this.findCardOnTable(payer, cardId);
      if (!card) throw new Error(`Card ${cardId} not found on table`);
      totalPaid += card.value;
      cardsToTransfer.push(card);
    }

    // Calculate remaining table value after these cards are removed
    const remainingTableValue = this.totalTableValue(payer) - totalPaid;
    if (totalPaid < action.amount && remainingTableValue > 0) {
      throw new Error("You must pay more — you still have assets on the table");
    }

    // Validation passed — now transfer cards
    for (const card of cardsToTransfer) {
      this.removeCardFromTable(payer, card.id);

      if (
        card.type === CardType.Property ||
        card.type === CardType.PropertyWildcard
      ) {
        if (
          card.type === CardType.PropertyWildcard &&
          card.colors &&
          card.colors.length > 1
        ) {
          // Always prompt the receiver to choose a color for wildcards.
          // They can pick "I'll decide later" to keep it unassigned.
          this.queueWildcardAssignment(state, source.id, card);
        } else {
          const color = card.colors?.[0] ?? PropertyColor.Brown;
          this.addPropertyToPlayer(source, card, color);
        }
      } else {
        source.bank.push(card);
      }
    }

    action.respondedPlayerIds.push(payerId);
    // Settle the win before resolving: resolving can end the turn, and the
    // turn of a finished game must stay with its holder. The source goes
    // first, so if both would win it is the source's game. The payer is
    // checked too: handing over a house (or a property of a set that carries
    // one) banks the building above it for the payer, which can lift their
    // own bank to the goal while they already hold the sets.
    this.checkWin(state, source);
    if (state.phase === GamePhase.Playing) this.checkWin(state, payer);
    if (state.phase === GamePhase.Playing) this.tryResolveAction(state);
    state.lastActivityAt = Date.now();
  }

  private resolveActionForPlayer(state: GameState, playerId: string): void {
    const turn = this.getTurn(state);
    const action = turn.pendingAction;
    if (!action) throw new Error("No pending action");

    switch (action.type) {
      case "slyDeal": {
        const source = this.getPlayer(state, action.sourcePlayerId);
        const target = this.getPlayer(state, playerId);
        const targetCardId = action.selectedCards?.targetCardId;
        if (!targetCardId) throw new Error("No target card selected");

        // The card was checked when the deal was played, so this only happens
        // for a deal from before that check. Refusing here would leave the
        // answer failing for good; the deal falls through instead.
        if (
          !this.findPropertyOnTable(target, targetCardId) ||
          this.isCardInCompleteSet(target, targetCardId)
        ) {
          break;
        }

        const card = this.removePropertyFromPlayer(target, targetCardId);

        // Check if it's a wildcard - if so, create pending assignment
        if (
          card.type === CardType.PropertyWildcard &&
          card.colors &&
          card.colors.length > 1
        ) {
          this.queueWildcardAssignment(state, source.id, card);
        } else {
          // Regular property or single-color wildcard
          const color = card.colors?.[0] ?? PropertyColor.Brown;
          this.addPropertyToPlayer(source, card, color);
        }

        this.checkWin(state, source);
        break;
      }

      case "forceDeal": {
        const source = this.getPlayer(state, action.sourcePlayerId);
        const target = this.getPlayer(state, playerId);
        const sourceCardId = action.selectedCards?.sourceCardId;
        const targetCardId = action.selectedCards?.targetCardId;
        if (!sourceCardId || !targetCardId)
          throw new Error("Missing card selections");

        // Both cards were checked when the deal was played; if either is gone
        // the deal falls through rather than failing the answer for good.
        if (
          !this.findPropertyOnTable(source, sourceCardId) ||
          !this.findPropertyOnTable(target, targetCardId)
        ) {
          break;
        }

        // Remove cards from both players
        const sourceCard = this.removePropertyFromPlayer(source, sourceCardId);
        const targetCard = this.removePropertyFromPlayer(target, targetCardId);

        // Handle target receiving source's card (might be wildcard)
        if (
          targetCard.type === CardType.PropertyWildcard &&
          targetCard.colors &&
          targetCard.colors.length > 1
        ) {
          this.queueWildcardAssignment(state, source.id, targetCard);
        } else {
          const targetColor = targetCard.colors?.[0] ?? PropertyColor.Brown;
          this.addPropertyToPlayer(source, targetCard, targetColor);
        }

        // Handle source receiving target's card (might be wildcard)
        if (
          sourceCard.type === CardType.PropertyWildcard &&
          sourceCard.colors &&
          sourceCard.colors.length > 1
        ) {
          this.queueWildcardAssignment(state, target.id, sourceCard);
        } else {
          const sourceColor = sourceCard.colors?.[0] ?? PropertyColor.Brown;
          this.addPropertyToPlayer(target, sourceCard, sourceColor);
        }

        // Check for wins
        this.checkWin(state, source);
        this.checkWin(state, target);
        break;
      }

      case "dealBreaker": {
        const source = this.getPlayer(state, action.sourcePlayerId);
        const target = this.getPlayer(state, playerId);
        const setColor = action.selectedCards?.targetSetColor;
        if (!setColor) throw new Error("No target set color");

        const setIdx = target.properties.findIndex(
          (s) => s.color === setColor && isSetComplete(s),
        );
        // Gone since it was played: the deal falls through (see Sly Deal).
        if (setIdx === -1) break;

        const [set] = target.properties.splice(setIdx, 1);
        source.properties.push(set!);
        this.checkWin(state, source);
        break;
      }

      default:
        break;
    }

    action.respondedPlayerIds.push(playerId);
    this.tryResolveAction(state);
  }

  private tryResolveAction(state: GameState): void {
    const turn = this.getTurn(state);
    const action = turn.pendingAction;
    // Responding to an action can resolve it as a side effect, so callers
    // can reach here with nothing left to resolve. That's a no-op, not an
    // error — this used to assert non-null and take the process down.
    if (!action) return;

    const allResponded = action.targetPlayerIds.every((id) =>
      action.respondedPlayerIds.includes(id),
    );

    if (allResponded) {
      turn.pendingAction = null;
      // Only change phase if there's no pending wildcard assignment
      if (!turn.pendingWildcardAssignment) {
        turn.phase = TurnPhase.Play;
        this.resumeTurnClock(state, turn);
        this.tryAutoEndTurn(state);
      }
    }
  }

  private queueWildcardAssignment(
    state: GameState,
    playerId: string,
    card: Card,
  ): void {
    const turn = this.getTurn(state);
    const player = this.getPlayer(state, playerId);

    // Place in unassigned temporarily
    this.addPropertyToPlayer(player, card, PropertyColor.Unassigned);

    const assignment = {
      playerId,
      cardId: card.id,
      availableColors: this.getAvailableColorsForWildcard(state, player, card),
    };

    if (!turn.pendingWildcardAssignments) {
      turn.pendingWildcardAssignments = [];
    }
    turn.pendingWildcardAssignments.push(assignment);

    // Set the legacy property to the first one for backwards compatibility
    turn.pendingWildcardAssignment = turn.pendingWildcardAssignments[0]!;

    turn.phase = TurnPhase.ActionPending;
    this.waitOnOthers(state);
  }

  // -- Rearrange properties --

  rearrangeProperty(
    state: GameState,
    playerId: string,
    cardId: string,
    toColor: PropertyColor,
    createNewSet?: boolean,
  ): void {
    this.assertCurrentPlayer(state, playerId);
    const player = this.getPlayer(state, playerId);

    // Find the card's current color before removing it
    let currentColor = PropertyColor.Unassigned;
    for (const set of player.properties) {
      if (set.cards.some((c) => c.id === cardId)) {
        currentColor = set.color;
        break;
      }
    }

    // Find the card on the table without removing it yet
    const card = this.findPropertyOnTable(player, cardId);
    if (!card) throw new Error("Card not found on table");

    // Validate BEFORE removing so the card isn't lost on error
    if (card.type !== CardType.PropertyWildcard) {
      throw new Error("Only wildcards can be rearranged");
    }
    if (
      !card.colors?.includes(toColor) &&
      toColor !== PropertyColor.Unassigned
    ) {
      throw new Error("Card cannot be used for that color");
    }

    if (
      toColor === PropertyColor.Unassigned &&
      state.settings.wildcardFlipCountsAsMove
    ) {
      throw new Error(
        "Rainbow sets are disabled when wildcard flips count as moves",
      );
    }

    // Flipping a wildcard that is already that colour changes nothing, and
    // must not cost a move: it is the second copy of a drag that went through.
    if (toColor === currentColor && !createNewSet) {
      throw new StaleRequestError("Already that colour");
    }

    // A flip that costs a move needs one left. Checked before anything moves,
    // so a refused flip leaves the table as it was; the turn can be sitting at
    // its last play (a hand over the limit holds it open to discard).
    const turn = this.getTurn(state);
    const costsMove =
      state.settings.wildcardFlipCountsAsMove &&
      turn.phase === TurnPhase.Play &&
      currentColor !== PropertyColor.Unassigned;
    if (costsMove && turn.cardsPlayed >= state.settings.movesPerTurn) {
      throw new Error("Already played maximum cards this turn");
    }

    // Now safe to remove and re-add. A house and hotel stay on the set the
    // wildcard leaves for now: a spare card of that colour held in another group
    // may take its place when the colour is regrouped, which keeps the set
    // complete. Whatever is still on an incomplete set afterwards goes to the bank.
    this.removePropertyFromPlayer(player, cardId, true);
    this.addPropertyToPlayer(player, card, toColor, false, createNewSet);

    // After moving the wildcard, regroup any orphaned properties of the old color
    if (currentColor !== PropertyColor.Unassigned) {
      if (currentColor !== toColor) this.regroupProperties(player, currentColor);
      this.bankBuildingsOnIncompleteSets(player, currentColor);
    }

    // A flip can complete the winning set; settle that before the move it
    // costs can end the turn.
    this.checkWin(state, player);

    // If setting is enabled, count this as a move (only during Play phase, not during steal/swap)
    // EXCEPTION: Moving a wildcard from the Rainbow set does not cost a move
    if (costsMove) {
      this.incrementPlays(state);
      this.tryAutoEndTurn(state);
    }

    state.lastActivityAt = Date.now();
  }

  /**
   * Move the house/hotel stack a card belongs to onto another complete set, or
   * into the bank. The stack is whatever sits on the source set, whichever of
   * its cards was dragged: house and hotel travel together, a lone house or a
   * lone hotel (legal when requireHouseBeforeHotel is off) travels alone.
   *
   * Every card moved costs one move, whatever wildcardFlipCountsAsMove says
   * (that setting is for wildcard flips): a house and hotel together are two,
   * a lone one is one. The move is refused, with nothing touched, when the
   * turn does not have that many left.
   */
  moveBuilding(
    state: GameState,
    playerId: string,
    cardId: string,
    to: BuildingDestination,
  ): void {
    this.assertCurrentPlayer(state, playerId);
    const turn = this.getTurn(state);
    if (turn.pendingAction || turn.phase === TurnPhase.ActionPending) {
      throw new Error("Must resolve pending action first");
    }
    // Both arrive off the wire. An undefined id would match the first set with
    // no house (`undefined === undefined`), and an undefined `to` would throw
    // a raw TypeError, so refuse them before anything is touched or paid for.
    if (typeof cardId !== "string") {
      throw new Error("Card is not a house or hotel on your table");
    }
    if (!to || typeof to !== "object") throw new Error("Invalid destination");

    const player = this.getPlayer(state, playerId);
    const source = player.properties.find(
      (s) => s.house?.id === cardId || s.hotel?.id === cardId,
    );
    if (!source) {
      // Banked a moment ago by the same drag: the second copy of it.
      const banked = player.bank.some(
        (c) =>
          c.id === cardId &&
          (c.type === CardType.House || c.type === CardType.Hotel),
      );
      throw banked
        ? new StaleRequestError("Already in the bank")
        : new Error("Card is not a house or hotel on your table");
    }
    const { house, hotel } = source;

    // One move per card moved. Counted from the stack, so it is known before
    // any other check can send the player down a different road.
    const cost = (house ? 1 : 0) + (hotel ? 1 : 0);
    const left = state.settings.movesPerTurn - turn.cardsPlayed;
    if (left < cost) {
      throw new Error(
        left <= 0
          ? "Already played maximum cards this turn"
          : `Moving a house and a hotel together takes 2 moves and you have ${left} left`,
      );
    }

    // Validate BEFORE touching anything so a rejected move loses no card.
    // The message comes off the wire, so don't assume `to` is well formed.
    if (to.kind !== "set" && to.kind !== "bank") {
      throw new Error("Invalid destination");
    }
    let target: PropertySet | null = null;
    if (to.kind === "set") {
      if (
        to.color === PropertyColor.Railroad ||
        to.color === PropertyColor.Utility ||
        to.color === PropertyColor.Unassigned
      ) {
        throw new Error(
          "Houses and hotels cannot go on Railroad, Utility or rainbow sets",
        );
      }
      const candidates = player.properties.filter(
        (s) => s !== source && s.color === to.color,
      );
      if (candidates.length === 0 && to.color === source.color) {
        // The stack is already there: the second copy of a drag that went through.
        throw new StaleRequestError("Already on that set");
      }
      // First set that can take the whole stack. If none can, report why the
      // first candidate could not.
      let firstBlocker: string | null = null;
      for (const set of candidates) {
        const blocker = this.buildingBlocker(state, set, house, hotel);
        if (!blocker) {
          target = set;
          break;
        }
        firstBlocker ??= blocker;
      }
      if (!target) throw new Error(firstBlocker ?? "Set is not complete");
    }

    source.house = null;
    source.hotel = null;
    if (target) {
      if (house) target.house = house;
      if (hotel) target.hotel = hotel;
    } else {
      if (house) player.bank.push(house);
      if (hotel) player.bank.push(hotel);
    }

    for (let i = 0; i < cost; i++) this.incrementPlays(state);
    this.checkWin(state, player);
    // A bank that completes the win ends the game; don't hand the turn on from
    // a finished one.
    if (state.phase === GamePhase.Playing) this.tryAutoEndTurn(state);
    state.lastActivityAt = Date.now();
  }

  /** Why `set` cannot take the given house/hotel, or null when it can. */
  private buildingBlocker(
    state: GameState,
    set: PropertySet,
    house: Card | null,
    hotel: Card | null,
  ): string | null {
    if (!isSetComplete(set)) return "Set is not complete";
    if (house && set.house) return "Set already has a house";
    if (hotel && set.hotel) return "Set already has a hotel";
    if (
      hotel &&
      state.settings.requireHouseBeforeHotel &&
      !house &&
      !set.house
    ) {
      return "Must have a house before placing a hotel";
    }
    return null;
  }

  assignReceivedWildcard(
    state: GameState,
    playerId: string,
    cardId: string,
    color: PropertyColor,
  ): void {
    const turn = this.getTurn(state);

    // The card was placed a moment ago by the same choice sent twice: late,
    // not wrong. Anything else is a real mistake.
    const placed = (): boolean => {
      const owner = state.players.find((p) => p.id === playerId);
      return !!owner && this.findPropertyOnTable(owner, cardId) !== null;
    };

    // Verify there's a pending assignment for this player and card
    if (
      !turn.pendingWildcardAssignments ||
      turn.pendingWildcardAssignments.length === 0
    ) {
      throw placed()
        ? new StaleRequestError("Wildcard already placed")
        : new Error("No pending wildcard assignment");
    }

    const assignmentIndex = turn.pendingWildcardAssignments.findIndex(
      (a) => a.playerId === playerId && a.cardId === cardId,
    );

    if (assignmentIndex === -1) {
      throw placed()
        ? new StaleRequestError("Wildcard already placed")
        : new Error("Not your wildcard to assign or wrong card");
    }

    const assignment = turn.pendingWildcardAssignments[assignmentIndex]!;
    if (!assignment.availableColors.includes(color)) {
      throw new Error("Invalid color for this wildcard");
    }

    const player = this.getPlayer(state, playerId);
    const card = this.removePropertyFromPlayer(player, cardId);

    // Assign the wildcard to the selected color
    this.addPropertyToPlayer(player, card, color);
    // Settle a win before the turn below can end on this very assignment.
    this.checkWin(state, player);

    // Remove this assignment
    turn.pendingWildcardAssignments.splice(assignmentIndex, 1);

    // Update legacy property
    turn.pendingWildcardAssignment = turn.pendingWildcardAssignments[0] ?? null;

    // Resume normal turn flow if no more assignments and no pending actions
    if (turn.pendingWildcardAssignments.length === 0 && !turn.pendingAction) {
      turn.phase = TurnPhase.Play;
      this.resumeTurnClock(state, turn);
      // If the wildcard assignment was the last thing blocking turn
      // completion (e.g. user played their 3rd action card which stole
      // a wildcard), auto-advance now. Without this the turn just sits
      // there and forces the player to manually click End Turn even
      // though they've used all their plays.
      this.tryAutoEndTurn(state);
    }

    state.lastActivityAt = Date.now();
  }

  // -- Helpers --

  private getAvailableColorsForWildcard(
    state: GameState,
    player: Player,
    card: Card,
  ): PropertyColor[] {
    if (!card.colors) return [];

    // For dual-color wildcards, they can always be placed as either color
    if (card.colors.length <= 2) {
      return card.colors;
    }

    // Multi-color wildcards can only be placed on existing incomplete sets, plus unassigned (unless rule is active)
    const validColors = card.colors.filter(
      (c) =>
        c !== PropertyColor.Unassigned &&
        player.properties.some(
          (s) =>
            s.color === c && s.cards.length > 0 && s.cards.length < SET_SIZE[c],
        ),
    );

    // Always allow "I'll decide later" (Unassigned) so the player
    // can defer the choice.
    validColors.push(PropertyColor.Unassigned);

    // Fallback: if the only option is Unassigned (no existing sets),
    // allow them to pick any color to start a new set.
    if (validColors.length <= 1) {
      return [
        ...card.colors.filter((c) => c !== PropertyColor.Unassigned),
        PropertyColor.Unassigned,
      ];
    }

    return validColors;
  }

  private getPlayer(state: GameState, playerId: string): Player {
    const player = state.players.find((p) => p.id === playerId);
    if (!player) throw new Error("Player not found");
    return player;
  }

  private getTurn(state: GameState): TurnState {
    if (!state.turn) throw new Error("No active turn");
    return state.turn;
  }

  private assertCurrentPlayer(state: GameState, playerId: string): void {
    // Nothing is played once somebody has won; a tap that was on its way when
    // the last card went down is late, not wrong.
    const turn = this.getTurn(state);
    if (state.phase === GamePhase.Finished) {
      throw new StaleRequestError(
        turn.playerId === playerId ? "The game is over" : "Not your turn",
      );
    }
    if (turn.playerId !== playerId) {
      if (this.endedTurnRecently(state, playerId)) {
        throw new StaleRequestError("Not your turn");
      }
      throw new Error("Not your turn");
    }
  }

  /**
   * The error for a card the player says they hold and do not. When it is
   * already on their table or in the discard pile the request is the second
   * copy of one that went through (a double tap), which is late, not wrong.
   */
  private missingFromHand(
    state: GameState,
    player: Player,
    cardId: string,
  ): Error {
    const done =
      this.findCardOnTable(player, cardId) !== null ||
      state.discardPile.some((c) => c.id === cardId);
    // A rematch dealt a moment ago: a card from the last game that somebody's
    // screen had not yet let go of is late, not wrong.
    const dealtAt = this.rematchedAt.get(state);
    const justDealt =
      dealtAt !== undefined && Date.now() - dealtAt <= RECENT_TURN_MS;
    return done || justDealt
      ? new StaleRequestError(`Card ${cardId} was already played`)
      : new Error(`Card ${cardId} not in hand`);
  }

  private assertCanPlay(state: GameState): void {
    const turn = this.getTurn(state);
    if (turn.phase === TurnPhase.ActionPending) {
      throw new Error("Must resolve pending action first");
    }
    if (turn.cardsPlayed >= state.settings.movesPerTurn) {
      throw new Error("Already played maximum cards this turn");
    }
  }

  private assertValidTarget(
    state: GameState,
    player: Player,
    targetPlayerId: unknown,
  ): void {
    if (typeof targetPlayerId !== "string") throw new Error("Pick a player");
    if (targetPlayerId === player.id) {
      throw new Error("You cannot target yourself");
    }
    if (!state.players.some((p) => p.id === targetPlayerId)) {
      throw new Error("Player not found");
    }
  }

  private assertCardType(card: Card, expected: CardType): void {
    if (card.type !== expected) {
      throw new Error(`Expected ${expected} but got ${card.type}`);
    }
  }

  private incrementPlays(state: GameState): void {
    state.turn!.cardsPlayed++;
  }

  private tryAutoEndTurn(state: GameState): void {
    // Nobody draws for a game that is already over; the turn stays with the
    // winner instead of passing to a player who can no longer act.
    if (state.phase !== GamePhase.Playing) return;
    const turn = this.getTurn(state);
    if (
      turn.cardsPlayed >= state.settings.movesPerTurn &&
      turn.phase === TurnPhase.Play &&
      !turn.pendingAction
    ) {
      const player = this.getPlayer(state, turn.playerId);
      const maxHand = state.settings.maxHandSize;
      // Auto-advance if unlimited hand size or within limit
      if (maxHand === 999 || player.hand.length <= maxHand) {
        this.advanceTurn(state);
      }
    }
  }

  private removeFromHand(player: Player, cardId: string): Card {
    const idx = player.hand.findIndex((c) => c.id === cardId);
    if (idx === -1) throw new Error("Card not in hand");
    return player.hand.splice(idx, 1)[0]!;
  }

  private setPendingAction(
    state: GameState,
    card: Card,
    action: PendingAction,
  ): void {
    state.discardPile.push(card);
    this.incrementPlays(state);
    action.id ??= crypto.randomUUID();
    state.turn!.pendingAction = action;
    state.turn!.phase = TurnPhase.ActionPending;
    this.waitOnOthers(state);
    this.settleAbsentTargets(state, action);
  }

  /**
   * Answer on behalf of any target who isn't around — an action aimed at an
   * empty seat would otherwise hang the turn waiting for a reply forever.
   */
  private settleAbsentTargets(state: GameState, action: PendingAction): void {
    // A birthday at a table where nobody else is around has nobody to collect
    // from. The turn would wait on answers that cannot come.
    if (action.targetPlayerIds.length === 0) {
      this.tryResolveAction(state);
      return;
    }
    for (const targetId of [...action.targetPlayerIds]) {
      if (state.turn?.pendingAction !== action) break;
      if (action.respondedPlayerIds.includes(targetId)) continue;
      const target = state.players.find((p) => p.id === targetId);
      if (target?.connected) continue;
      if (!target) {
        // Not at the table at all — there is nothing to collect from them, and
        // waiting on a seat that no longer exists hangs the turn for good.
        action.respondedPlayerIds.push(targetId);
        if (state.turn) this.tryResolveAction(state);
        continue;
      }
      try {
        this.autoRespondFor(state, action, targetId);
      } catch {
        action.respondedPlayerIds.push(targetId);
        if (state.turn) this.tryResolveAction(state);
      }
    }
  }

  private addPropertyToPlayer(
    player: Player,
    card: Card,
    color: PropertyColor | null,
    groupWithUnassigned?: boolean,
    createNewSet?: boolean,
  ): void {
    // Convert null to Unassigned for wildcards
    const targetColor = color ?? PropertyColor.Unassigned;

    let set = undefined;

    if (!createNewSet) {
      set = player.properties.find(
        (s) =>
          s.color === targetColor && s.cards.length < SET_SIZE[targetColor],
      );
    }

    if (!set) {
      set = { color: targetColor, cards: [], house: null, hotel: null };
      player.properties.push(set);
    }

    set.cards.push(card);

    // Auto-assign unassigned wildcards when explicitly requested via groupWithUnassigned
    if (targetColor !== PropertyColor.Unassigned && groupWithUnassigned) {
      this.autoAssignWildcardsInSet(player, set);
    }
  }

  private autoAssignWildcardsInSet(
    player: Player,
    targetSet: PropertySet,
  ): void {
    // Find unassigned wildcards that can be assigned to this color
    const unassignedSet = player.properties.find(
      (s) => s.color === PropertyColor.Unassigned,
    );
    if (!unassignedSet || unassignedSet.cards.length === 0) return;

    const targetColor = targetSet.color;
    if (targetColor === PropertyColor.Unassigned) return;

    // Move compatible wildcards from unassigned to the target set
    const cardsToMove: Card[] = [];
    for (const card of unassignedSet.cards) {
      if (
        card.type === CardType.PropertyWildcard &&
        card.colors?.includes(targetColor)
      ) {
        if (
          targetSet.cards.length + cardsToMove.length <
          SET_SIZE[targetColor]
        ) {
          cardsToMove.push(card);
        }
      }
    }

    // Move the cards
    for (const card of cardsToMove) {
      const idx = unassignedSet.cards.findIndex((c) => c.id === card.id);
      if (idx !== -1) {
        unassignedSet.cards.splice(idx, 1);
        targetSet.cards.push(card);
      }
    }

    // Clean up empty unassigned set
    if (unassignedSet.cards.length === 0) {
      const setIdx = player.properties.findIndex(
        (s) => s.color === PropertyColor.Unassigned,
      );
      if (setIdx !== -1) {
        player.properties.splice(setIdx, 1);
      }
    }
  }

  /**
   * Takes a property off the table. A house and hotel on a set that is no longer
   * complete go to the bank, unless `keepBuildings` leaves them on the set for
   * the caller to settle (a set left with no cards cannot hold them, so they
   * are banked either way).
   */
  private removePropertyFromPlayer(
    player: Player,
    cardId: string,
    keepBuildings = false,
  ): Card {
    for (const set of player.properties) {
      const idx = set.cards.findIndex((c) => c.id === cardId);
      if (idx !== -1) {
        const [card] = set.cards.splice(idx, 1);
        // If set becomes empty, remove it. If it had house/hotel and is no longer complete, orphan them.
        if (!isSetComplete(set) && (!keepBuildings || set.cards.length === 0)) {
          if (set.house) {
            // Orphan the house — put it in a standalone property "slot"
            player.bank.push(set.house);
            set.house = null;
          }
          if (set.hotel) {
            player.bank.push(set.hotel);
            set.hotel = null;
          }
        }
        if (set.cards.length === 0) {
          player.properties = player.properties.filter((s) => s !== set);
        }
        return card!;
      }
    }
    throw new Error("Card not found in properties");
  }

  /** A house or hotel on a set of this colour that is not complete goes to the bank. */
  private bankBuildingsOnIncompleteSets(
    player: Player,
    color: PropertyColor,
  ): void {
    for (const set of player.properties) {
      if (set.color !== color || isSetComplete(set)) continue;
      if (set.house) {
        player.bank.push(set.house);
        set.house = null;
      }
      if (set.hotel) {
        player.bank.push(set.hotel);
        set.hotel = null;
      }
    }
  }

  /**
   * Regroups all property sets of a given color. 
   * When a wildcard is removed from a set, orphaned properties may be left in separate sets.
   * This consolidates them into fewer sets.
   */
  private regroupProperties(player: Player, color: PropertyColor): void {
    // Find all sets of the specified color
    const setsOfColor = player.properties.filter((s) => s.color === color);
    
    if (setsOfColor.length <= 1) {
      return; // Nothing to regroup
    }

    // Collect all cards and houses/hotels from these sets
    const allCards: Card[] = [];
    const houses: Card[] = [];
    const hotels: Card[] = [];

    for (const set of setsOfColor) {
      allCards.push(...set.cards);
      if (set.house) houses.push(set.house);
      if (set.hotel) hotels.push(set.hotel);
    }

    // Remove all existing sets of this color
    player.properties = player.properties.filter((s) => s.color !== color);

    // Re-add all cards, which will naturally group them optimally
    for (const card of allCards) {
      this.addPropertyToPlayer(player, card, color, false, false);
    }

    // Re-add houses and hotels to complete sets
    const completeSets = player.properties.filter(
      (s) => s.color === color && isSetComplete(s)
    );
    
    for (const house of houses) {
      const targetSet = completeSets.find((s) => !s.house && !s.hotel);
      if (targetSet) {
        targetSet.house = house;
      } else {
        player.bank.push(house); // No valid set, return to bank
      }
    }

    for (const hotel of hotels) {
      const targetSet = completeSets.find((s) => !s.hotel);
      if (targetSet) {
        targetSet.hotel = hotel;
      } else {
        player.bank.push(hotel); // No valid set, return to bank
      }
    }
  }

  private removeCardFromTable(player: Player, cardId: string): Card {
    // Check bank
    const bankIdx = player.bank.findIndex((c) => c.id === cardId);
    if (bankIdx !== -1) {
      return player.bank.splice(bankIdx, 1)[0]!;
    }

    // Check properties
    for (const set of player.properties) {
      if (set.house?.id === cardId) {
        const card = set.house;
        set.house = null;
        // A hotel cannot stay on a set with no house under it.
        if (set.hotel) {
          player.bank.push(set.hotel);
          set.hotel = null;
        }
        return card;
      }
      if (set.hotel?.id === cardId) {
        const card = set.hotel;
        set.hotel = null;
        return card;
      }
      const idx = set.cards.findIndex((c) => c.id === cardId);
      if (idx !== -1) {
        const [card] = set.cards.splice(idx, 1);
        if (!isSetComplete(set)) {
          if (set.house) {
            player.bank.push(set.house);
            set.house = null;
          }
          if (set.hotel) {
            player.bank.push(set.hotel);
            set.hotel = null;
          }
        }
        if (set.cards.length === 0) {
          player.properties = player.properties.filter((s) => s !== set);
        }
        return card!;
      }
    }

    throw new Error("Card not found on table");
  }

  private findCardOnTable(player: Player, cardId: string): Card | null {
    // Check bank
    const bankCard = player.bank.find((c) => c.id === cardId);
    if (bankCard) return bankCard;

    // Check properties (cards, house, hotel)
    for (const set of player.properties) {
      if (set.house?.id === cardId) return set.house;
      if (set.hotel?.id === cardId) return set.hotel;
      const card = set.cards.find((c) => c.id === cardId);
      if (card) return card;
    }
    return null;
  }

  private findPropertyOnTable(player: Player, cardId: string): Card | null {
    for (const set of player.properties) {
      const card = set.cards.find((c) => c.id === cardId);
      if (card) return card;
    }
    return null;
  }

  private isCardInCompleteSet(player: Player, cardId: string): boolean {
    for (const set of player.properties) {
      if (isSetComplete(set) && set.cards.some((c) => c.id === cardId)) {
        return true;
      }
    }
    return false;
  }

  private calculateRent(player: Player, color: PropertyColor): number {
    return rentFor(player, color);
  }

  private totalTableValue(player: Player): number {
    return tableValue(player);
  }

  /**
   * Finish the game for `player` if they now meet every winning condition:
   * `setsToWin` complete sets (distinct colours unless duplicates are allowed)
   * and, when a money goal is set, a bank of at least that much. The money goal
   * is a second requirement, not another way to win, so whichever half is met
   * last is what ends the game. Run it right after anything that can grow the
   * player's sets or bank, before the turn is allowed to end.
   */
  checkWin(state: GameState, player: Player): void {
    const completeSets = player.properties.filter((s) => isSetComplete(s));

    let winCount = 0;
    if (state.settings.allowDuplicateSets) {
      winCount = completeSets.length;
    } else {
      const uniqueColors = new Set(completeSets.map((s) => s.color));
      winCount = uniqueColors.size;
    }

    const moneyGoal = state.settings.moneyGoal ?? 0;
    const hasMoney = moneyGoal <= 0 || bankTotal(player) >= moneyGoal;

    if (winCount >= state.settings.setsToWin && hasMoney) {
      state.phase = GamePhase.Finished;
      state.winner = player.id;
    }
  }

  resignPlayer(state: GameState, playerId: string): void {
    if (state.phase !== GamePhase.Playing) {
      throw new Error("Cannot resign when game is not in progress");
    }

    const player = this.getPlayer(state, playerId);
    player.connected = false;

    // Remove from properties and bank (forfeit all assets)
    player.hand = [];
    player.bank = [];
    player.properties = [];

    // Same cleanup as walking out: settle what the table owed them, pass the
    // turn on, and end the game only if fewer than two players are left.
    this.handlePlayerLeft(state, player);

    state.lastActivityAt = Date.now();
  }
}
