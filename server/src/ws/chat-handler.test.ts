import { describe, it, expect, afterEach } from "bun:test";
import { FakeSocket, createTable, type Client, type Table } from "./test-harness.ts";
import { GamePhase, type ChatMessage, type ServerMessage } from "../models/types.ts";

let table: Table | null = null;
afterEach(() => {
  table?.destroy();
  table = null;
});

const chatsOf = (c: { ws: FakeSocket }): ChatMessage[] =>
  c.ws.inbox.flatMap((m) => (m.type === "CHAT_MESSAGE" ? [m.payload.message] : []));
const historiesOf = (c: { ws: FakeSocket }): ChatMessage[][] =>
  c.ws.inbox.flatMap((m) => (m.type === "CHAT_HISTORY" ? [m.payload.messages] : []));
const anyChat = (c: { ws: FakeSocket }): boolean =>
  c.ws.inbox.some((m: ServerMessage) => m.type === "CHAT_MESSAGE" || m.type === "CHAT_HISTORY");

/** A socket that is connected but sits in no room. */
function stranger(t: Table): { ws: FakeSocket; send(type: string, payload?: unknown): void } {
  const ws = new FakeSocket();
  t.sockets.push(ws);
  t.handlers.open(ws as never);
  ws.inbox.length = 0;
  return {
    ws,
    send: (type, payload) => t.handlers.message(ws as never, JSON.stringify({ type, payload })),
  };
}

describe("chat over the websocket", () => {
  it("delivers a message to every player of the room and nobody else", () => {
    table = createTable();
    const room1 = table.rooms.createRoom();
    const room2 = table.rooms.createRoom();
    table.rooms.setRoomVisibility(room1.id, true);
    const ann = table.connect("Ann", room1.id);
    const bob = table.connect("Bob", room1.id);
    const cy = table.connect("Cy", room2.id);
    const watcher = stranger(table);
    watcher.send("SPECTATE_ROOM", { roomCode: room1.id });
    for (const c of [ann, bob, cy]) c.clear();
    watcher.ws.inbox.length = 0;

    ann.send("CHAT_SEND", { text: "hello" });

    for (const c of [ann, bob]) {
      expect(chatsOf(c)).toHaveLength(1);
      expect(chatsOf(c)[0]).toMatchObject({ text: "hello", name: "Ann", playerId: ann.id });
    }
    expect(anyChat(cy)).toBe(false);
    expect(anyChat(watcher)).toBe(false);
  });

  it("sends history on join and rejoin, an empty one too", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann, bob] = clients as [Client, Client];
    ann.send("CHAT_SEND", { text: "one" });
    bob.send("CHAT_SEND", { text: "two" });
    expect(game.chat!.map((m) => m.text)).toEqual(["one", "two"]);

    table.drop(bob);
    const back = table.connect("Bob", game.id, bob.id);
    const histories = historiesOf(back);
    expect(histories).toHaveLength(1);
    expect(histories[0]!.map((m) => m.text)).toEqual(["one", "two"]);

    const fresh = table.rooms.createRoom();
    const first = table.connect("Dee", fresh.id);
    expect(historiesOf(first)).toEqual([[]]);
  });

  it("refuses empty, long and too-fast messages to the sender only", () => {
    table = createTable();
    const room = table.rooms.createRoom();
    const ann = table.connect("Ann", room.id);
    const bob = table.connect("Bob", room.id);
    ann.clear();
    bob.clear();

    ann.send("CHAT_SEND", { text: "   " });
    ann.send("CHAT_SEND", { text: "x".repeat(201) });
    expect(ann.errors()).toHaveLength(2);
    expect(anyChat(ann)).toBe(false);
    expect(anyChat(bob)).toBe(false);

    for (let i = 0; i < 5; i++) ann.send("CHAT_SEND", { text: `m${i}` });
    ann.send("CHAT_SEND", { text: "one too many" });
    expect(ann.errors()).toHaveLength(3);
    expect(chatsOf(bob).map((m) => m.text)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  });

  it("refuses a message from a socket in no room or only spectating", () => {
    table = createTable();
    const room = table.rooms.createRoom();
    table.rooms.setRoomVisibility(room.id, true);
    const ann = table.connect("Ann", room.id);
    ann.clear();
    const lost = stranger(table);
    const watcher = stranger(table);
    watcher.send("SPECTATE_ROOM", { roomCode: room.id });
    watcher.ws.inbox.length = 0;

    lost.send("CHAT_SEND", { text: "hi" });
    watcher.send("CHAT_SEND", { text: "hi" });

    expect(lost.ws.inbox.some((m) => m.type === "ERROR")).toBe(true);
    expect(watcher.ws.inbox.some((m) => m.type === "ERROR")).toBe(true);
    expect(anyChat(ann)).toBe(false);
    expect(room.chat ?? []).toEqual([]);
  });

  it("counts chat as activity", () => {
    table = createTable();
    const room = table.rooms.createRoom();
    const ann = table.connect("Ann", room.id);
    room.lastActivityAt = 1;
    ann.send("CHAT_SEND", { text: "still here" });
    expect(Date.now() - room.lastActivityAt).toBeLessThan(2_000);
  });

  it("keeps history across a rematch and a return to the lobby", () => {
    table = createTable();
    const { game, clients } = table.start({ humans: ["Ann", "Bob"] });
    const [ann] = clients as [Client];
    ann.send("CHAT_SEND", { text: "gg" });

    game.phase = GamePhase.Finished;
    game.winner = ann.id;
    ann.send("REMATCH");
    expect(game.phase as GamePhase).toBe(GamePhase.Playing);
    expect(game.chat!.map((m) => m.text)).toEqual(["gg"]);

    game.phase = GamePhase.Finished;
    game.winner = ann.id;
    ann.send("RETURN_TO_LOBBY");
    expect(game.phase as GamePhase).toBe(GamePhase.Waiting);
    expect(game.chat!.map((m) => m.text)).toEqual(["gg"]);
  });
});
