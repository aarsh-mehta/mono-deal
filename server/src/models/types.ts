export enum PropertyColor {
  Brown = "brown",
  LightBlue = "lightBlue",
  Pink = "pink",
  Orange = "orange",
  Red = "red",
  Yellow = "yellow",
  Green = "green",
  DarkBlue = "darkBlue",
  Railroad = "railroad",
  Utility = "utility",
  Unassigned = "unassigned", // Used for Rainbow wildcard sets
}

export enum CardType {
  Money = "money",
  Property = "property",
  PropertyWildcard = "propertyWildcard",
  RentDual = "rentDual",
  RentWild = "rentWild",
  PassGo = "passGo",
  SlyDeal = "slyDeal",
  ForceDeal = "forceDeal",
  DealBreaker = "dealBreaker",
  DebtCollector = "debtCollector",
  Birthday = "birthday",
  JustSayNo = "justSayNo",
  DoubleTheRent = "doubleTheRent",
  House = "house",
  Hotel = "hotel",
}

export interface Card {
  id: string;
  type: CardType;
  value: number;
  name?: string;
  colors?: PropertyColor[];
}

export interface GameSettings {
  maxHandSize: number;
  turnTimer: number;
  allowDuplicateSets: boolean;
  wildcardFlipCountsAsMove: boolean;
  botSpeed: "slow" | "normal" | "fast" | "instant";
  movesPerTurn: number;
  setsToWin: number;
  requireHouseBeforeHotel: boolean;
  drawCardsPerTurn: number;
  /**
   * Bank total a player needs in addition to the required sets: they win only
   * with both. 0 turns the requirement off, leaving the sets rule alone.
   */
  moneyGoal: number;
  /** Full 106-card decks dealt into one pile. */
  deckCount: number;
}

export const DEFAULT_SETTINGS: GameSettings = {
  maxHandSize: 7,
  turnTimer: 30,
  allowDuplicateSets: true,
  wildcardFlipCountsAsMove: false,
  botSpeed: "normal",
  movesPerTurn: 3,
  setsToWin: 3,
  requireHouseBeforeHotel: true,
  drawCardsPerTurn: 2,
  moneyGoal: 0,
  deckCount: 1,
};

/**
 * What a player has banked, the money half of the win (see `moneyGoal`).
 * Properties and cards in hand do not count.
 */
export function bankTotal(player: Pick<Player, "bank">): number {
  let total = 0;
  for (const card of player.bank) total += card.value;
  return total;
}

/**
 * Settings handed to us by a client are untrusted. They arrive on the
 * room-creation endpoint before anybody has joined, so there is no host to
 * vouch for them, and again in the lobby's UPDATE_SETTINGS message, which is
 * just as much a payload off the wire. Keep only known keys carrying a
 * plausible value; anything else falls back to the room's default rather than
 * reaching the engine.
 */
export function sanitizeSettings(input: unknown): Partial<GameSettings> {
  if (!input || typeof input !== "object") return {};
  const raw = input as Record<string, unknown>;
  const out: Partial<GameSettings> = {};

  type NumericKey =
    | "maxHandSize"
    | "turnTimer"
    | "movesPerTurn"
    | "setsToWin"
    | "drawCardsPerTurn"
    | "moneyGoal"
    | "deckCount";
  type BooleanKey =
    | "allowDuplicateSets"
    | "wildcardFlipCountsAsMove"
    | "requireHouseBeforeHotel";

  const int = (key: NumericKey, min: number, max: number) => {
    const value = raw[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    out[key] = Math.round(Math.min(max, Math.max(min, value)));
  };
  const bool = (key: BooleanKey) => {
    const value = raw[key];
    if (typeof value === "boolean") out[key] = value;
  };

  // maxHandSize 999 is the panel's "no limit"; turnTimer 0 is "off".
  int("maxHandSize", 1, 999);
  int("turnTimer", 0, 600);
  int("movesPerTurn", 1, 5);
  int("setsToWin", 1, 5);
  int("drawCardsPerTurn", 1, 5);
  // 0 is "off". A goal of 1-9M asks for next to nothing on top of the sets, so
  // those snap up to the 10M floor rather than down to off.
  int("moneyGoal", 0, 150);
  if (out.moneyGoal !== undefined && out.moneyGoal > 0 && out.moneyGoal < 10) {
    out.moneyGoal = 10;
  }
  int("deckCount", 1, 4);
  bool("allowDuplicateSets");
  bool("wildcardFlipCountsAsMove");
  bool("requireHouseBeforeHotel");
  if (
    raw.botSpeed === "slow" ||
    raw.botSpeed === "normal" ||
    raw.botSpeed === "fast" ||
    raw.botSpeed === "instant"
  ) {
    out.botSpeed = raw.botSpeed;
  }

  return out;
}

export const SET_SIZE: Record<PropertyColor, number> = {
  [PropertyColor.Brown]: 2,
  [PropertyColor.LightBlue]: 3,
  [PropertyColor.Pink]: 3,
  [PropertyColor.Orange]: 3,
  [PropertyColor.Red]: 3,
  [PropertyColor.Yellow]: 3,
  [PropertyColor.Green]: 3,
  [PropertyColor.DarkBlue]: 2,
  [PropertyColor.Railroad]: 4,
  [PropertyColor.Utility]: 2,
  [PropertyColor.Unassigned]: 999, // Unassigned wildcards can stack infinitely
};

export const RENT_VALUES: Record<PropertyColor, number[]> = {
  [PropertyColor.Brown]: [1, 2],
  [PropertyColor.LightBlue]: [1, 2, 3],
  [PropertyColor.Pink]: [1, 2, 4],
  [PropertyColor.Orange]: [1, 3, 5],
  [PropertyColor.Red]: [2, 3, 6],
  [PropertyColor.Yellow]: [2, 4, 6],
  [PropertyColor.Green]: [2, 4, 7],
  [PropertyColor.DarkBlue]: [3, 8],
  [PropertyColor.Railroad]: [1, 2, 3, 4],
  [PropertyColor.Utility]: [1, 2],
  [PropertyColor.Unassigned]: [0],
};

export interface PropertySet {
  color: PropertyColor;
  cards: Card[];
  house: Card | null;
  hotel: Card | null;
}

/** Where a house/hotel stack can go: another complete set, or the bank. */
export type BuildingDestination =
  | { kind: "set"; color: PropertyColor }
  | { kind: "bank" };

/**
 * The host of a room: the first human, not whoever sits first. A person who
 * comes back after being dropped is seated after the bots, so position alone
 * would make a bot the host and leave every human without the host controls.
 */
export function hostOf<T extends { isBot?: boolean }>(
  players: readonly T[],
): T | undefined {
  return players.find((p) => !p.isBot) ?? players[0];
}

export function isSetComplete(set: PropertySet): boolean {
  return set.cards.length >= SET_SIZE[set.color];
}

/**
 * What `player` could charge for rent on `color`: every set of that colour
 * counts together, buildings add only to a complete set. 0 with none.
 */
export function rentFor(
  player: Pick<Player, "properties">,
  color: PropertyColor,
): number {
  let totalCards = 0;
  let hasHouse = false;
  let hasHotel = false;

  for (const set of player.properties) {
    if (set.color === color) {
      totalCards += set.cards.length;
      if (set.house) hasHouse = true;
      if (set.hotel) hasHotel = true;
    }
  }

  if (totalCards === 0) return 0;

  const rents = RENT_VALUES[color];
  const idx = Math.min(totalCards, rents.length) - 1;
  let rent = rents[idx]!;

  if (totalCards >= SET_SIZE[color]) {
    if (hasHouse) rent += 3;
    if (hasHotel) rent += 4;
  }

  return rent;
}

/** Everything on the player's table that could be handed over: bank, properties, buildings. */
export function tableValue(
  player: Pick<Player, "bank" | "properties">,
): number {
  let total = 0;
  for (const card of player.bank) total += card.value;
  for (const set of player.properties) {
    for (const card of set.cards) total += card.value;
    if (set.house) total += set.house.value;
    if (set.hotel) total += set.hotel.value;
  }
  return total;
}

export function getSetRent(set: PropertySet): number {
  const rents = RENT_VALUES[set.color];
  const idx = Math.min(set.cards.length, rents.length) - 1;
  if (idx < 0) return 0;
  let rent = rents[idx]!;
  if (isSetComplete(set) && set.house) rent += 3;
  if (isSetComplete(set) && set.hotel) rent += 4;
  return rent;
}

export interface Player {
  id: string;
  name: string;
  hand: Card[];
  bank: Card[];
  properties: PropertySet[];
  connected: boolean;
  isBot?: boolean;
}

export enum GamePhase {
  Waiting = "waiting",
  Playing = "playing",
  Finished = "finished",
}

export enum TurnPhase {
  Draw = "draw",
  Play = "play",
  Discard = "discard",
  ActionPending = "actionPending",
}

export interface PendingAction {
  /**
   * Names this action for as long as it is waiting. A reply that carries an id
   * is only taken for the action it was written for, so one that arrives late
   * (a second tap, a state update that crossed it on the way) cannot be
   * counted against whatever is waiting by then. Rooms saved before this
   * existed have none, and replies without one are taken as before.
   */
  id?: string;
  type:
    | "rent"
    | "debtCollector"
    | "birthday"
    | "slyDeal"
    | "forceDeal"
    | "dealBreaker";
  sourcePlayerId: string;
  targetPlayerIds: string[];
  amount?: number;
  respondedPlayerIds: string[];
  /** For Just Say No chains: tracks which players have active JSN exchanges */
  justSayNoChain?: {
    targetPlayerId: string;
    initiatorTargetId: string; // the target who first played JSN in this chain
    depth: number; // odd = target said no, even = source countered
  };
  /** For sly deal / force deal / deal breaker — which cards are being targeted */
  selectedCards?: {
    sourceCardId?: string;
    targetCardId?: string;
    targetSetColor?: PropertyColor;
  };
}

export interface PendingWildcardAssignment {
  playerId: string; // Player who needs to assign the wildcard
  cardId: string; // The wildcard card that needs assignment
  availableColors: PropertyColor[]; // Colors this wildcard can be assigned to
}

export interface TurnState {
  playerId: string;
  cardsPlayed: number;
  phase: TurnPhase;
  pendingAction: PendingAction | null;
  pendingWildcardAssignments?: PendingWildcardAssignment[];
  pendingWildcardAssignment: PendingWildcardAssignment | null; // Keep for backward compatibility, but we'll use the array
  rentMultiplier: number; // Tracks active "Double the Rent" multiplier (1 = normal, 2 = doubled, 4 = double-doubled)
  expiresAt: number | null; // Timestamp when the current turn/action expires
  pausedTimeLeft: number | null; // How much time was left when paused
  /**
   * While the turn waits on other players (an action to answer, a wildcard to
   * place) the turn clock is paused, so this is the deadline for the answer:
   * somebody who walked away from their screen cannot hold the table forever.
   * Only set when the room has a turn timer.
   */
  responseExpiresAt?: number | null;
}

/** One line of a room's text chat. */
export interface ChatMessage {
  id: string;
  playerId: string;
  /** The sender's seat name when they sent it. */
  name: string;
  text: string;
  at: number;
}

export interface GameState {
  id: string;
  players: Player[];
  deck: Card[];
  discardPile: Card[];
  currentPlayerIndex: number;
  phase: GamePhase;
  turn: TurnState | null;
  winner: string | null;
  createdAt: number;
  lastActivityAt: number;
  startedAt?: number;
  settings: GameSettings;
  gameEndedBroadcasted?: boolean;
  /** Public rooms are listed in the lobby browser and can be spectated. */
  isPublic: boolean;
  /** The room's recent chat (never sent with the game state). */
  chat?: ChatMessage[];
}

/** A public room as shown in the lobby browser. Never includes card data. */
export interface PublicRoomSummary {
  roomCode: string;
  hostName: string;
  playerCount: number;
  botCount: number;
  maxPlayers: number;
  spectatorCount: number;
  phase: GamePhase;
  createdAt: number;
  /** False once the game has started or the room is full. */
  joinable: boolean;
  settings: Pick<
    GameSettings,
    | "turnTimer"
    | "movesPerTurn"
    | "setsToWin"
    | "maxHandSize"
    | "allowDuplicateSets"
  >;
}

export type ClientGameState = Omit<GameState, "deck" | "players"> & {
  deckCount: number;
  players: ClientPlayer[];
  // Server clock at the moment this snapshot was built. turn.expiresAt is a
  // server timestamp, so a client whose clock disagrees (a drifted container
  // or device clock) can't compare it to its own Date.now(). Pairing the two
  // lets the client work out how much time is actually left.
  serverNow: number;
};

export interface ClientPlayer {
  id: string;
  name: string;
  handCount: number;
  bank: Card[];
  properties: PropertySet[];
  connected: boolean;
  hand?: Card[];
  isBot?: boolean;
}

export function toClientState(
  state: GameState,
  forPlayerId: string,
): ClientGameState {
  // The draw pile is never sent; chat has its own messages.
  const { deck, players, chat: _chat, ...rest } = state;
  return {
    ...rest,
    deckCount: deck.length,
    serverNow: Date.now(),
    players: players.map((p) => ({
      id: p.id,
      name: p.name,
      handCount: p.hand.length,
      bank: p.bank,
      properties: p.properties,
      connected: p.connected,
      hand: p.id === forPlayerId ? p.hand : undefined,
      isBot: p.isBot,
    })),
  };
}

// WebSocket message types

export type ClientMessage =
  | { type: "CHAT_SEND"; payload: { text: string } }
  | {
      type: "JOIN_ROOM";
      // playerId is the caller's previous seat, if it has one. Optional: a
      // first-time joiner has none, and an old client may not send it.
      payload: { roomCode: string; playerName: string; playerId?: string };
    }
  | { type: "REMOVE_PLAYER"; payload: { playerIdToRemove: string } }
  | { type: "START_GAME" }
  | { type: "PLAY_CARD_TO_BANK"; payload: { cardId: string } }
  | {
      type: "PLAY_CARD_TO_PROPERTY";
      payload: {
        cardId: string;
        asColor: PropertyColor | null;
        groupWithUnassigned?: boolean;
        createNewSet?: boolean;
      };
    }
  | { type: "PLAY_ACTION_CARD"; payload: PlayActionPayload }
  | { type: "END_TURN" }
  | { type: "DISCARD_CARDS"; payload: { cardIds: string[] } }
  | { type: "PAY_WITH_CARDS"; payload: { cardIds: string[] } & ActionRef }
  | { type: "JUST_SAY_NO"; payload?: ActionRef }
  | { type: "ACCEPT_ACTION"; payload?: ActionRef }
  // "Where are we?": the sender is given the current state and nothing else.
  // The client sends it as a heartbeat, so a dead connection or a missed
  // update shows up within seconds rather than at the next reload.
  | { type: "SYNC" }
  | { type: "SELECT_PAYMENT_CARDS"; payload: { cardIds: string[] } }
  | {
      type: "REARRANGE_PROPERTY";
      payload: {
        cardId: string;
        toColor: PropertyColor;
        createNewSet?: boolean;
      };
    }
  | {
      type: "MOVE_BUILDING";
      payload: { cardId: string; to: BuildingDestination };
    }
  | {
      type: "ASSIGN_RECEIVED_WILDCARD";
      payload: { cardId: string; color: PropertyColor };
    }
  | { type: "UPDATE_SETTINGS"; payload: { settings: Partial<GameSettings> } }
  | {
      type: "SET_ROOM_VISIBILITY";
      payload: { isPublic: boolean };
    }
  | { type: "LIST_PUBLIC_ROOMS" }
  | { type: "SPECTATE_ROOM"; payload: { roomCode: string } }
  | { type: "LEAVE_SPECTATE" }
  | { type: "REMATCH" }
  | { type: "RETURN_TO_LOBBY" }
  | { type: "ADD_BOT" }
  | { type: "RESIGN" }
  | { type: "LEAVE_ROOM" }
  | { type: "UPDATE_PLAYER_NAME"; payload: { playerName: string } }
  | {
      type: "DEV_INJECT_CARD";
      payload: {
        cardType: CardType;
        targetPlayerId?: string;
        colors?: PropertyColor[];
      };
    }
  | {
      type: "DEV_GIVE_COMPLETE_SET";
      payload: { color: PropertyColor; targetPlayerId?: string };
    }
  | {
      type: "DEV_GIVE_BUILDINGS";
      payload: { color: PropertyColor; targetPlayerId?: string };
    }
  | {
      type: "DEV_SET_MONEY";
      payload: { amount: number; targetPlayerId?: string };
    };

/**
 * What a reply to a pending action says it is answering: the action's id and
 * how deep its Just Say No chain was on the sender's screen (0 for none). Both
 * are optional, so a client that sends neither is taken as before.
 */
export interface ActionRef {
  actionId?: string;
  chainDepth?: number;
}

export type PlayActionPayload =
  | { action: "passGo"; cardId: string }
  | {
      action: "slyDeal";
      cardId: string;
      targetPlayerId: string;
      targetCardId: string;
    }
  | {
      action: "forceDeal";
      cardId: string;
      myCardId: string;
      targetPlayerId: string;
      targetCardId: string;
    }
  | {
      action: "dealBreaker";
      cardId: string;
      targetPlayerId: string;
      targetSetColor: PropertyColor;
    }
  | { action: "debtCollector"; cardId: string; targetPlayerId: string }
  | { action: "birthday"; cardId: string }
  | { action: "rentDual"; cardId: string; color: PropertyColor }
  | {
      action: "rentWild";
      cardId: string;
      color: PropertyColor;
      targetPlayerId: string;
    }
  | { action: "doubleTheRent"; cardId: string }
  | { action: "house"; cardId: string; setColor: PropertyColor }
  | { action: "hotel"; cardId: string; setColor: PropertyColor };

/**
 * A banner shown to every connected client — a scheduled restart, most often.
 *
 * `scheduledAt` is absolute rather than a remaining duration so the countdown
 * stays correct across reconnects and across the restart itself; the client
 * corrects for its own clock drift using the `serverNow` sent alongside it.
 */
export interface ServerNotice {
  /** Stable across rebroadcasts, so a dismissal sticks to one announcement. */
  id: string;
  kind: "maintenance" | "custom";
  /** Epoch ms — when the server expects to go down. */
  scheduledAt: number;
  /** Only for kind "custom". Shown verbatim, so it is not translated. */
  message?: string;
  /** Epoch ms — when a non-maintenance announcement should disappear. */
  expiresAt?: number;
  /** Custom notices are announcements by default; opt in to a countdown. */
  showCountdown?: boolean;
}

export type ServerMessage =
  | {
      type: "ROOM_JOINED";
      payload: { playerId: string; roomCode: string; state: ClientGameState };
    }
  | { type: "GAME_STATE_UPDATE"; payload: { state: ClientGameState } }
  | { type: "ERROR"; payload: { message: string } }
  | { type: "PLAYER_JOINED"; payload: { playerName: string; playerId: string } }
  | { type: "PLAYER_LEFT"; payload: { playerId: string } }
  | { type: "GAME_STARTED" }
  | { type: "TURN_STARTED"; payload: { playerId: string } }
  | { type: "ACTION_REQUIRED"; payload: { action: PendingAction } }
  | { type: "GAME_ENDED"; payload: { winnerId: string; winnerName: string } }
  | { type: "REMATCH_STARTED"; payload: { state: ClientGameState } }
  | { type: "RETURNED_TO_LOBBY" }
  | { type: "ONLINE_COUNT"; payload: { count: number } }
  | {
      type: "SERVER_NOTICE";
      payload: { notice: ServerNotice | null; serverNow: number };
    }
  | { type: "PUBLIC_ROOMS"; payload: { rooms: PublicRoomSummary[] } }
  | {
      type: "SPECTATING";
      payload: { roomCode: string; state: ClientGameState };
    }
  | { type: "SPECTATE_ENDED"; payload: { reason: string } }
  | { type: "CHAT_MESSAGE"; payload: { message: ChatMessage } }
  | { type: "CHAT_HISTORY"; payload: { messages: ChatMessage[] } };
