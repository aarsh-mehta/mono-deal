/**
 * A table you can drive the way the real server is driven: fake sockets sent
 * through the real websocket handlers, a real room manager and the real bot
 * driver. Tests build the position they need by editing the room's state
 * directly, then play it by sending messages as a client would.
 */
import { RoomManager } from "../rooms/room-manager.ts";
import { createWebSocketHandlers } from "./websocket-handler.ts";
import {
  type Card,
  type ClientGameState,
  type GameSettings,
  type GameState,
  type Player,
  type ServerMessage,
  CardType,
  PropertyColor,
  SET_SIZE,
} from "../models/types.ts";

interface WSData {
  playerId: string | null;
  roomCode: string | null;
  spectatingRoom: string | null;
  watchingLobby: boolean;
}

/** The slice of a Bun socket the handlers touch. */
export class FakeSocket {
  data: WSData = {
    playerId: null,
    roomCode: null,
    spectatingRoom: null,
    watchingLobby: false,
  };
  inbox: ServerMessage[] = [];
  closed = false;

  send(raw: string): void {
    this.inbox.push(JSON.parse(raw) as ServerMessage);
  }

  close(): void {
    this.closed = true;
  }
}

export interface Client {
  ws: FakeSocket;
  name: string;
  /** Send a message exactly as the browser does. */
  send(type: string, payload?: unknown): void;
  /** Every ERROR message received so far, oldest first. */
  errors(): string[];
  /** The newest state this client has been sent. */
  state(): ClientGameState;
  /** How many state updates this client has received. */
  updates(): number;
  /** Forget what has been received so far. */
  clear(): void;
  readonly id: string;
}

export function createTable() {
  const rooms = new RoomManager();
  const { handlers, resumeBotTurns, stopBroadcasting, botsIdle } =
    createWebSocketHandlers(rooms);
  const sockets: FakeSocket[] = [];

  function connect(name: string, code: string, previousId?: string): Client {
    const ws = new FakeSocket();
    sockets.push(ws);
    handlers.open(ws as never);
    const client = makeClient(ws, name);
    client.send("JOIN_ROOM", {
      roomCode: code,
      playerName: name,
      playerId: previousId,
    });
    return client;
  }

  function makeClient(ws: FakeSocket, name: string): Client {
    const lastState = (): ClientGameState => {
      for (let i = ws.inbox.length - 1; i >= 0; i--) {
        const m = ws.inbox[i]!;
        if (m.type === "GAME_STATE_UPDATE") return m.payload.state;
        if (m.type === "ROOM_JOINED") return m.payload.state;
      }
      throw new Error(`${name} has not been sent any state`);
    };
    return {
      ws,
      name,
      send(type, payload) {
        handlers.message(ws as never, JSON.stringify({ type, payload }));
      },
      errors() {
        return ws.inbox.flatMap((m) =>
          m.type === "ERROR" ? [m.payload.message] : [],
        );
      },
      state: lastState,
      updates() {
        return ws.inbox.filter(
          (m) => m.type === "GAME_STATE_UPDATE" || m.type === "ROOM_JOINED",
        ).length;
      },
      clear() {
        ws.inbox.length = 0;
      },
      get id() {
        return ws.data.playerId!;
      },
    };
  }

  /** Close a client's socket the way a dropped connection does. */
  function drop(client: Client): void {
    handlers.close(client.ws as never);
  }

  function destroy(): void {
    stopBroadcasting();
    rooms.destroy();
  }

  /**
   * A room with the given humans seated and `bots` bots added, settings
   * applied, and the game started. Returns the live game state.
   */
  function start(opts: {
    humans: string[];
    bots?: number;
    settings?: Partial<GameSettings>;
  }): { code: string; game: GameState; clients: Client[] } {
    const game = rooms.createRoom({
      settings: {
        botSpeed: "instant",
        turnTimer: 0,
        ...opts.settings,
      },
    });
    const clients = opts.humans.map((n) => connect(n, game.id));
    for (let i = 0; i < (opts.bots ?? 0); i++) clients[0]!.send("ADD_BOT");
    clients[0]!.send("START_GAME");
    clients.forEach((c) => c.clear());
    return { code: game.id, game, clients };
  }

  return {
    rooms,
    handlers,
    connect,
    drop,
    start,
    destroy,
    resumeBotTurns,
    botsIdle,
    sockets,
  };
}

export type Table = ReturnType<typeof createTable>;

// -- Positions ---------------------------------------------------------------

let serial = 0;
export function card(partial: Partial<Card>): Card {
  return {
    id: `t${++serial}`,
    type: CardType.Money,
    value: 0,
    ...partial,
  };
}

export function money(value: number): Card {
  return card({ type: CardType.Money, value });
}

export function property(color: PropertyColor, value = 1): Card {
  return card({ type: CardType.Property, value, colors: [color] });
}

export function wildcard(colors: PropertyColor[], value = 0): Card {
  return card({ type: CardType.PropertyWildcard, value, colors });
}

export function action(type: CardType, value = 1): Card {
  return card({ type, value });
}

/** Put a full set of `color` on a player's table. */
export function giveSet(player: Player, color: PropertyColor): Card[] {
  const cards = Array.from({ length: SET_SIZE[color] }, () =>
    property(color),
  );
  player.properties.push({ color, cards, house: null, hotel: null });
  return cards;
}

export function playerOf(game: GameState, id: string): Player {
  return game.players.find((p) => p.id === id)!;
}

/** Whoever holds the turn. */
export function turnHolder(game: GameState): Player {
  return playerOf(game, game.turn!.playerId);
}
