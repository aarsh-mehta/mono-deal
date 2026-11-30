import type { ServerWebSocket } from "bun";
import {
  type ActionRef,
  type BuildingDestination,
  type ClientMessage,
  type GameState,
  type ServerMessage,
  GamePhase,
  hostOf,
  sanitizeSettings,
  toClientState,
} from "../models/types.ts";
import { RoomManager } from "../rooms/room-manager.ts";
import { StaleRequestError } from "../engine/game-engine.ts";
import { BotPlayer } from "../engine/bot.ts";
import { createBotDriver } from "../engine/bot-driver.ts";
import { getRandomBotName } from "../utils/bot-names.ts";
import { devTools } from "../dev-tools.ts";
import { NoticeService } from "../notice.ts";
import { track } from "../analytics.ts";
import { ChatRateLimiter, appendChat, chatOf, cleanChatText } from "../chat.ts";

interface WSData {
  playerId: string | null;
  roomCode: string | null;
  /** Room this socket is spectating (never one it's playing in). */
  spectatingRoom: string | null;
  /** True while the socket sits on the lobby screen wanting room updates. */
  watchingLobby: boolean;
}

type GameWebSocket = ServerWebSocket<WSData>;

const playerSockets = new Map<string, GameWebSocket>();

// All connected WebSockets, for broadcasts that go to everyone.
const allSockets = new Set<GameWebSocket>();

// Spectator sockets per room code.
const spectatorSockets = new Map<string, Set<GameWebSocket>>();

// Pending auto-end timers per room (cancelled if a human reconnects)
const autoEndTimers = new Map<string, Timer>();

/**
 * How long a seat in a game in progress is held for someone whose socket
 * closed. A refresh, a phone locking or a network blip all close the socket
 * exactly the way quitting does, so dropping on close threw people out of
 * their own game. Within the window they sit back down where they were.
 */
const SEAT_HOLD_MS = 60_000;

// Player id -> timer that drops them once their held seat runs out.
const seatHoldTimers = new Map<string, Timer>();

export function createWebSocketHandlers(
  roomManager: RoomManager,
  notices?: NoticeService,
) {
  function send(ws: GameWebSocket, message: ServerMessage): void {
    ws.send(JSON.stringify(message));
  }

  const chatLimiter = new ChatRateLimiter();

  /** To the players of a room only: spectators do not get chat. */
  function sendToPlayers(roomCode: string, message: ServerMessage): void {
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    const json = JSON.stringify(message);
    for (const player of game.players) {
      playerSockets.get(player.id)?.send(json);
    }
  }

  function handleChatSend(ws: GameWebSocket, rawText: unknown): void {
    const { roomCode, playerId } = ws.data;
    const game = roomCode ? roomManager.getRoom(roomCode) : null;
    const player = game?.players.find((p) => p.id === playerId);
    if (!roomCode || !playerId || !game || !player) {
      throw new Error("Join a room to chat");
    }
    const text = cleanChatText(rawText);
    if (text === null) throw new Error("Message must be 1 to 200 characters");
    const now = Date.now();
    if (!chatLimiter.allow(playerId, now)) {
      throw new Error("You are sending messages too fast");
    }
    const message = { id: crypto.randomUUID(), playerId, name: player.name, text, at: now };
    appendChat(game, message);
    game.lastActivityAt = now;
    sendToPlayers(roomCode, { type: "CHAT_MESSAGE", payload: { message } });
  }

  /**
   * "N players online" on the home screen means people at a table: connected
   * human players across every room, the same number /api/online reports.
   * Counting sockets instead counted everyone with the site open, menu and
   * lobby browser and spare tabs included, which read as far more players
   * than there were.
   *
   * The count moves when people sit down, drop or leave, not only when a
   * socket opens, so it is checked wherever room state is broadcast and sent
   * on only when it has changed.
   */
  let lastOnlineCount = -1;

  function onlineCountJson(): string {
    return JSON.stringify({
      type: "ONLINE_COUNT",
      payload: { count: roomManager.getOnlineCount() },
    });
  }

  function broadcastOnlineCountIfChanged(): void {
    const count = roomManager.getOnlineCount();
    if (count === lastOnlineCount) return;
    lastOnlineCount = count;
    const msg = onlineCountJson();
    for (const sock of allSockets) {
      sock.send(msg);
    }
  }

  // ── Server notice ──────────────────────────────────────────────────
  // One global banner (scheduled maintenance, most often), pushed the same
  // way the online count is. The countdown itself is the client's job: it
  // gets an absolute time and ticks locally, so an hour-long warning costs
  // exactly one message per connection.

  function noticeJson(): string {
    return JSON.stringify({
      type: "SERVER_NOTICE",
      // Clocks drift by minutes on phones. Sending the server's own idea of
      // now lets the client render a countdown that matches when the server
      // actually goes down, rather than when its own clock thinks it will.
      payload: { notice: notices?.get() ?? null, serverNow: Date.now() },
    });
  }

  function broadcastNotice(): void {
    const json = noticeJson();
    for (const sock of allSockets) {
      sock.send(json);
    }
  }

  notices?.subscribe(broadcastNotice);

  function broadcastToRoom(
    roomCode: string,
    message: ServerMessage,
    excludePlayerId?: string,
  ): void {
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    const json = JSON.stringify(message);
    for (const player of game.players) {
      if (player.id === excludePlayerId) continue;
      const sock = playerSockets.get(player.id);
      if (sock) {
        sock.send(json);
      }
    }
    // Spectators see the same room-level events players do.
    for (const sock of spectatorSockets.get(roomCode) ?? []) {
      sock.send(json);
    }
  }

  function sendStateToAll(roomCode: string): void {
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    for (const player of game.players) {
      const sock = playerSockets.get(player.id);
      if (sock) {
        send(sock, {
          type: "GAME_STATE_UPDATE",
          payload: { state: toClientState(game, player.id) },
        });
      }
    }

    const spectators = spectatorSockets.get(roomCode);
    if (spectators?.size) {
      // An empty player id matches nobody, so no hand is ever revealed.
      const json = JSON.stringify({
        type: "GAME_STATE_UPDATE",
        payload: { state: toClientState(game, "") },
      });
      for (const sock of spectators) {
        sock.send(json);
      }
    }

    broadcastPublicRoomsIfChanged();
  }

  // ── Public room browser ────────────────────────────────────────────
  // Lobby watchers get pushed the room list whenever it actually changes.
  // sendStateToAll() covers most transitions; the interval catches the
  // rest (room reaping, a lobby going quiet) without extra bookkeeping.
  let lastPublicRoomsJson = "";

  function publicRoomsJson(): string {
    return JSON.stringify({
      type: "PUBLIC_ROOMS",
      payload: { rooms: roomManager.listPublicRooms() },
    });
  }

  function sendPublicRooms(ws: GameWebSocket): void {
    const json = publicRoomsJson();
    lastPublicRoomsJson = json;
    ws.send(json);
  }

  function broadcastPublicRoomsIfChanged(): void {
    broadcastOnlineCountIfChanged();
    let hasWatchers = false;
    for (const sock of allSockets) {
      if (sock.data.watchingLobby) {
        hasWatchers = true;
        break;
      }
    }
    if (!hasWatchers) return;

    const json = publicRoomsJson();
    if (json === lastPublicRoomsJson) return;
    lastPublicRoomsJson = json;
    for (const sock of allSockets) {
      if (sock.data.watchingLobby) sock.send(json);
    }
  }

  const publicRoomsInterval = setInterval(broadcastPublicRoomsIfChanged, 5000);

  function spectatorCount(roomCode: string): number {
    return spectatorSockets.get(roomCode)?.size ?? 0;
  }

  function removeSpectator(ws: GameWebSocket): void {
    const roomCode = ws.data.spectatingRoom;
    if (!roomCode) return;
    ws.data.spectatingRoom = null;
    const set = spectatorSockets.get(roomCode);
    if (!set) return;
    set.delete(ws);
    if (set.size === 0) spectatorSockets.delete(roomCode);
  }

  roomManager.setSpectatorCountProvider(spectatorCount);

  roomManager.setOnStateChange((roomCode) => {
    sendStateToAll(roomCode);
    // A game can end without anyone sending a message — a turn timing out, or
    // seats being swept after a restart leaving too few players to carry on.
    checkGameEnd(roomCode, "resign");
    // The same goes for a turn: a clock running out hands it on with no message.
    checkTurnChanged(roomCode);
    checkBotTurn(roomCode);
  });

  roomManager.setOnRoomCleaned((roomCode, playerIds) => {
    announcedTurn.delete(roomCode);
    for (const id of playerIds) {
      playerSockets.delete(id);
      chatLimiter.forget(id);
    }
    for (const sock of spectatorSockets.get(roomCode) ?? []) {
      sock.data.spectatingRoom = null;
      send(sock, {
        type: "SPECTATE_ENDED",
        payload: { reason: "This game closed" },
      });
    }
    spectatorSockets.delete(roomCode);
    broadcastPublicRoomsIfChanged();
  });

  function handleMessage(ws: GameWebSocket, raw: string): void {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      send(ws, {
        type: "ERROR",
        payload: { message: "Invalid message format" },
      });
      return;
    }

    try {
      switch (msg.type) {
        case "JOIN_ROOM":
          handleJoinRoom(
            ws,
            msg.payload.roomCode,
            msg.payload.playerName,
            msg.payload.playerId,
          );
          break;

        case "START_GAME":
          handleStartGame(ws);
          break;

        case "PLAY_CARD_TO_BANK":
          handlePlayCardToBank(ws, msg.payload.cardId);
          break;

        case "PLAY_CARD_TO_PROPERTY":
          handlePlayCardToProperty(
            ws,
            msg.payload.cardId,
            msg.payload.asColor,
            msg.payload.groupWithUnassigned,
            msg.payload.createNewSet,
          );
          break;

        case "PLAY_ACTION_CARD":
          handlePlayActionCard(ws, msg.payload);
          break;

        case "END_TURN":
          handleEndTurn(ws);
          break;

        case "DISCARD_CARDS":
          handleDiscardCards(ws, msg.payload.cardIds);
          break;

        case "PAY_WITH_CARDS":
          handlePayWithCards(ws, msg.payload.cardIds, msg.payload);
          break;

        case "JUST_SAY_NO":
          handleJustSayNo(ws, msg.payload);
          break;

        case "ACCEPT_ACTION":
          handleAcceptAction(ws, msg.payload);
          break;

        case "SYNC":
          handleSync(ws);
          break;

        case "REARRANGE_PROPERTY":
          handleRearrangeProperty(
            ws,
            msg.payload.cardId,
            msg.payload.toColor,
            msg.payload.createNewSet,
          );
          break;

        case "MOVE_BUILDING":
          handleMoveBuilding(ws, msg.payload.cardId, msg.payload.to);
          break;

        case "ASSIGN_RECEIVED_WILDCARD":
          handleAssignReceivedWildcard(
            ws,
            msg.payload.cardId,
            msg.payload.color,
          );
          break;

        case "CHAT_SEND":
          handleChatSend(ws, (msg.payload as { text?: unknown } | undefined)?.text);
          break;

        case "UPDATE_SETTINGS":
          handleUpdateSettings(ws, msg.payload.settings);
          break;

        case "SET_ROOM_VISIBILITY":
          handleSetRoomVisibility(ws, msg.payload.isPublic);
          break;

        case "LIST_PUBLIC_ROOMS":
          ws.data.watchingLobby = true;
          sendPublicRooms(ws);
          break;

        case "SPECTATE_ROOM":
          handleSpectateRoom(ws, msg.payload.roomCode);
          break;

        case "LEAVE_SPECTATE":
          removeSpectator(ws);
          broadcastPublicRoomsIfChanged();
          break;

        case "REMATCH":
          handleRematch(ws);
          break;

        case "RETURN_TO_LOBBY":
          handleReturnToLobby(ws);
          break;

        case "ADD_BOT":
          handleAddBot(ws);
          break;

        case "REMOVE_PLAYER":
          handleRemovePlayer(ws, msg.payload.playerIdToRemove);
          break;

        case "RESIGN":
          handleResign(ws);
          break;

        case "LEAVE_ROOM":
          handleLeaveRoom(ws);
          break;

        case "UPDATE_PLAYER_NAME":
          handleUpdatePlayerName(ws, msg.payload.playerName);
          break;

        case "DEV_INJECT_CARD":
          handleDevInjectCard(
            ws,
            msg.payload.cardType,
            msg.payload.targetPlayerId ?? "",
            msg.payload.colors,
          );
          break;

        case "DEV_GIVE_COMPLETE_SET":
          handleDevGiveCompleteSet(
            ws,
            msg.payload.color,
            msg.payload.targetPlayerId ?? "",
          );
          break;

        case "DEV_GIVE_BUILDINGS":
          handleDevGiveBuildings(
            ws,
            msg.payload.color,
            msg.payload.targetPlayerId ?? "",
          );
          break;

        case "DEV_SET_MONEY":
          handleDevSetMoney(
            ws,
            msg.payload.amount,
            msg.payload.targetPlayerId ?? "",
          );
          break;

        default:
          send(ws, {
            type: "ERROR",
            payload: { message: "Unknown message type" },
          });
      }
    } catch (err: any) {
      // A request that only arrived late (the second half of a double tap, a
      // play that crossed an update) is nothing to alarm anybody with. Hand
      // the sender the table as it is now, so whatever their screen shows is
      // brought into line, and say nothing.
      if (err instanceof StaleRequestError) {
        sendStateTo(ws);
        return;
      }
      send(ws, {
        type: "ERROR",
        payload: { message: err.message ?? "Unknown error" },
      });
    }
  }

  /** The current table, for the one socket that asked (or whose request was late). */
  function sendStateTo(ws: GameWebSocket): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) return;
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    send(ws, {
      type: "GAME_STATE_UPDATE",
      payload: { state: toClientState(game, playerId) },
    });
  }

  /**
   * "Where are we?" The client asks on a timer, so a connection that has died
   * quietly, or an update that never arrived, is noticed in seconds. Answered
   * with the table as it is; a turn found waiting on something that can no
   * longer happen is put right first, for everyone.
   */
  function handleSync(ws: GameWebSocket): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) return;
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    if (roomManager.getEngine().healTurn(game)) {
      afterChange(roomCode);
      return;
    }
    sendStateTo(ws);
  }

  /**
   * What follows any change to a room's game: tell the table, announce a win
   * or a new turn, and let the bots take their move. Every handler that
   * changes the game ends here, so none can change it without telling anyone.
   */
  function afterChange(roomCode: string, turnPlayerBefore?: string): void {
    sendStateToAll(roomCode);
    checkGameEnd(roomCode);
    checkTurnChanged(roomCode, turnPlayerBefore);
    checkBotTurn(roomCode);
  }

  function handleJoinRoom(
    ws: GameWebSocket,
    roomCode: string,
    playerName: string,
    previousPlayerId?: string,
  ): void {
    // Throws "Game is full" / "Game already started" when a public room
    // filled up or started between the browser listing and this join.
    const { game, player, reclaimed } = roomManager.joinRoom(
      roomCode,
      playerName,
      previousPlayerId,
    );

    removeSpectator(ws);
    ws.data.watchingLobby = false;
    ws.data.playerId = player.id;
    ws.data.roomCode = roomCode;
    playerSockets.set(player.id, ws);
    cancelSeatHold(player.id);

    // Somebody coming back to a table that was left waiting on something that
    // can no longer happen (a turn stuck mid-action while they were away) finds
    // it put right, not as they left it.
    roomManager.getEngine().healTurn(game);

    // Cancel any pending auto-end timer (human reconnected)
    const pendingEnd = autoEndTimers.get(roomCode);
    if (pendingEnd) {
      clearTimeout(pendingEnd);
      autoEndTimers.delete(roomCode);
    }

    send(ws, {
      type: "ROOM_JOINED",
      payload: {
        playerId: player.id,
        roomCode,
        state: toClientState(game, player.id),
      },
    });
    send(ws, { type: "CHAT_HISTORY", payload: { messages: chatOf(game) } });

    // Somebody sitting back down after a dropped socket is not an arrival, and
    // announcing it would have the room applaud every flap.
    if (!reclaimed) {
      broadcastToRoom(
        roomCode,
        {
          type: "PLAYER_JOINED",
          payload: { playerName: player.name, playerId: player.id },
        },
        player.id,
      );
    }

    sendStateToAll(roomCode);
  }

  function handleUpdatePlayerName(
    ws: GameWebSocket,
    playerName: string,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const trimmed = playerName.trim().slice(0, 20);
    if (!trimmed) throw new Error("Name cannot be empty");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");
    if (game.phase !== GamePhase.Waiting)
      throw new Error("Cannot change name during a game");

    const player = game.players.find((p) => p.id === playerId);
    if (!player) throw new Error("Player not found");

    player.name = trimmed;
    sendStateToAll(roomCode);
  }

  function handleStartGame(ws: GameWebSocket): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    // The game is already running (the button was pressed twice, or by two
    // people): nothing to do but make sure this screen shows it.
    if (roomManager.getRoom(roomCode)?.phase !== GamePhase.Waiting) {
      sendStateTo(ws);
      return;
    }

    roomManager.startGame(roomCode);
    broadcastToRoom(roomCode, { type: "GAME_STARTED" });
    sendStateToAll(roomCode);

    track("game_started");
    announceTurn(roomCode);

    checkBotTurn(roomCode);
  }

  function handlePlayCardToBank(ws: GameWebSocket, cardId: string): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager.getEngine().playCardToBank(game, playerId, cardId);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handlePlayCardToProperty(
    ws: GameWebSocket,
    cardId: string,
    asColor: any,
    groupWithUnassigned?: boolean,
    createNewSet?: boolean,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager
      .getEngine()
      .playCardToProperty(
        game,
        playerId,
        cardId,
        asColor,
        groupWithUnassigned,
        createNewSet,
      );
    afterChange(roomCode, turnPlayerBefore);
  }

  function handlePlayActionCard(ws: GameWebSocket, payload: any): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager.getEngine().playActionCard(game, playerId, payload);
    sendStateToAll(roomCode);

    if (game.turn?.pendingAction) {
      broadcastToRoom(roomCode, {
        type: "ACTION_REQUIRED",
        payload: { action: game.turn.pendingAction },
      });
    }

    checkGameEnd(roomCode);
    checkTurnChanged(roomCode, turnPlayerBefore);
    checkBotTurn(roomCode);
  }

  function handleEndTurn(ws: GameWebSocket): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager.getEngine().endTurn(game, playerId);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handleDiscardCards(ws: GameWebSocket, cardIds: string[]): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager.getEngine().discardCards(game, playerId, cardIds);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handlePayWithCards(
    ws: GameWebSocket,
    cardIds: string[],
    ref?: ActionRef,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    const engine = roomManager.getEngine();
    // A payment is for the debt the payer was looking at. If that one is
    // settled and another is waiting, this must not be counted against it.
    engine.checkActionRef(game, ref);
    engine.respondPayWithCards(game, playerId, cardIds);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handleJustSayNo(ws: GameWebSocket, ref?: ActionRef): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    const engine = roomManager.getEngine();
    engine.checkActionRef(game, ref);
    engine.respondJustSayNo(game, playerId);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handleAcceptAction(ws: GameWebSocket, ref?: ActionRef): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    const engine = roomManager.getEngine();
    engine.checkActionRef(game, ref);
    engine.respondAcceptAction(game, playerId);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handleRearrangeProperty(
    ws: GameWebSocket,
    cardId: string,
    toColor: any,
    createNewSet?: boolean,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager
      .getEngine()
      .rearrangeProperty(game, playerId, cardId, toColor, createNewSet);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handleMoveBuilding(
    ws: GameWebSocket,
    cardId: string,
    to: BuildingDestination,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager.getEngine().moveBuilding(game, playerId, cardId, to);
    afterChange(roomCode, turnPlayerBefore);
  }

  function handleAssignReceivedWildcard(
    ws: GameWebSocket,
    cardId: string,
    color: any,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode)!;
    const turnPlayerBefore = game.turn?.playerId;
    roomManager
      .getEngine()
      .assignReceivedWildcard(game, playerId, cardId, color);
    // Placing the wildcard can finish the turn, or the game.
    afterChange(roomCode, turnPlayerBefore);
  }

  const botDriver = createBotDriver({
    getRoom: (code) => roomManager.getRoom(code),
    engine: roomManager.getEngine(),
    bot: new BotPlayer(roomManager.getEngine()),
    onChange: (code) => {
      sendStateToAll(code);
      checkGameEnd(code);
      checkTurnChanged(code);
    },
  });
  const checkBotTurn = botDriver.check;

  function handleAddBot(ws: GameWebSocket): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");
    if (game.phase !== GamePhase.Waiting)
      throw new Error("Cannot add bot after game started");

    const usedNames = game.players.map((p) => p.name);
    const botName = getRandomBotName(usedNames);
    const bot = roomManager.getEngine().addPlayer(game, botName);
    bot.isBot = true;

    broadcastToRoom(roomCode, {
      type: "PLAYER_JOINED",
      payload: { playerName: bot.name, playerId: bot.id },
    });
    sendStateToAll(roomCode);
  }

  function handleRemovePlayer(
    ws: GameWebSocket,
    playerIdToRemove: string,
  ): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");
    if (game.phase !== GamePhase.Waiting)
      throw new Error("Cannot remove player after game started");

    // Only host can remove players
    if (hostOf(game.players)?.id !== playerId) {
      throw new Error("Only the host can remove players");
    }

    roomManager.getEngine().removePlayer(game, playerIdToRemove);

    broadcastToRoom(roomCode, {
      type: "PLAYER_LEFT",
      payload: { playerId: playerIdToRemove },
    });
    sendStateToAll(roomCode);
  }

  /** Whose turn each room was last told it is, so a turn is announced once however it came to change. */
  const announcedTurn = new Map<string, string>();

  /** Tell the room whose turn it is, whether or not they were told already. */
  function announceTurn(roomCode: string): void {
    const turn = roomManager.getRoom(roomCode)?.turn;
    if (!turn) return;
    announcedTurn.set(roomCode, turn.playerId);
    broadcastToRoom(roomCode, {
      type: "TURN_STARTED",
      payload: { playerId: turn.playerId },
    });
  }

  /**
   * Announce the turn if it has changed hands since the room was last told.
   * Turns are handed on by people's plays, by bots, by a clock running out and
   * by somebody leaving; all of them come through here, so a player is told
   * "your turn" however it came to be (a bot finishing its turn used to say
   * nothing at all).
   */
  function checkTurnChanged(
    roomCode: string,
    previousTurnPlayerId?: string,
  ): void {
    const game = roomManager.getRoom(roomCode);
    if (!game || !game.turn) return;
    const told = announcedTurn.get(roomCode) ?? previousTurnPlayerId;
    if (game.turn.playerId !== told) announceTurn(roomCode);
    else announcedTurn.set(roomCode, game.turn.playerId);
  }

  function handleUpdateSettings(
    ws: GameWebSocket,
    settings: Partial<any>,
  ): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");
    if (game.phase !== GamePhase.Waiting)
      throw new Error("Cannot change settings after game started");

    game.settings = { ...game.settings, ...sanitizeSettings(settings) };
    sendStateToAll(roomCode);
  }

  function handleSetRoomVisibility(ws: GameWebSocket, isPublic: boolean): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");
    if (hostOf(game.players)?.id !== playerId) {
      throw new Error("Only the host can change game visibility");
    }

    roomManager.setRoomVisibility(roomCode, isPublic);
    if (isPublic) track("room_made_public");
    sendStateToAll(roomCode);
  }

  function handleSpectateRoom(ws: GameWebSocket, roomCode: string): void {
    if (ws.data.playerId) {
      throw new Error("Leave your current game before spectating");
    }

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");
    if (!game.isPublic) throw new Error("This game isn't public");
    if (game.phase === GamePhase.Waiting) {
      throw new Error("That game hasn't started yet");
    }

    removeSpectator(ws);
    ws.data.spectatingRoom = roomCode;
    ws.data.watchingLobby = false;

    let sockets = spectatorSockets.get(roomCode);
    if (!sockets) {
      sockets = new Set();
      spectatorSockets.set(roomCode, sockets);
    }
    sockets.add(ws);

    send(ws, {
      type: "SPECTATING",
      payload: { roomCode, state: toClientState(game, "") },
    });
    track("room_spectated");
    broadcastPublicRoomsIfChanged();
  }

  /**
   * Players with an open connection to this room. A player who resigned is
   * marked not-connected in the game but still has their screen open, so
   * "connected" in the game state is not the same as "here".
   */
  function presentPlayerIds(game: GameState): Set<string> {
    return new Set(
      game.players.filter((p) => playerSockets.has(p.id)).map((p) => p.id),
    );
  }

  function handleRematch(ws: GameWebSocket): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    // Only the end screen offers a rematch. Anyone else's tap on it is the
    // second one (two people pressing it, one person pressing twice): the
    // game they asked for is already running, and dealing again would throw
    // the hands out from under everyone who has started playing it.
    if (game.phase !== GamePhase.Finished) {
      sendStateTo(ws);
      return;
    }

    roomManager.getEngine().rematchGame(game, presentPlayerIds(game));
    track("rematch");

    broadcastToRoom(roomCode, { type: "GAME_STARTED" });
    sendStateToAll(roomCode);

    if (game.turn) announceTurn(roomCode);

    checkBotTurn(roomCode);
  }

  function handleReturnToLobby(ws: GameWebSocket): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    // Same as a rematch: the way back to the lobby is on the end screen, and a
    // late tap on it must not break up a game somebody has started since.
    if (game.phase !== GamePhase.Finished) {
      sendStateTo(ws);
      return;
    }

    roomManager.getEngine().returnToLobby(game, presentPlayerIds(game));
    broadcastToRoom(roomCode, { type: "RETURNED_TO_LOBBY" });
    sendStateToAll(roomCode);
  }

  function handleResign(ws: GameWebSocket): void {
    const { roomCode, playerId } = ws.data;
    if (!roomCode || !playerId) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    roomManager.getEngine().resignPlayer(game, playerId);
    sendStateToAll(roomCode);
    checkGameEnd(roomCode, "resign");
    checkBotTurn(roomCode);
  }

  function checkGameEnd(roomCode: string, endedBy: "win" | "resign" = "win"): void {
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    if (
      game.phase === GamePhase.Finished &&
      game.winner &&
      !game.gameEndedBroadcasted
    ) {
      game.gameEndedBroadcasted = true;
      const winner = game.players.find((p) => p.id === game.winner);
      broadcastToRoom(roomCode, {
        type: "GAME_ENDED",
        payload: {
          winnerId: game.winner,
          winnerName: winner?.name ?? "Unknown",
        },
      });

      const duration = game.startedAt
        ? Math.round((Date.now() - game.startedAt) / 1000)
        : 0;
      track("game_ended", {
        duration_seconds: duration,
        ended_by: endedBy,
      });
    }
  }

  function handleClose(ws: GameWebSocket): void {
    const { playerId, roomCode } = ws.data;
    removeSpectator(ws);

    // A socket that has already been replaced is a reconnected player's old
    // one finally going away. Now that rejoining reclaims the same seat, acting
    // on this close would evict the live session and pull its owner out of the
    // room they are sitting in.
    if (playerId && playerSockets.get(playerId) !== ws) return;

    if (playerId) {
      playerSockets.delete(playerId);
    }
    if (!roomCode || !playerId) return;

    const game = roomManager.getRoom(roomCode);
    if (!game) return;

    // Mid-game, a closed socket is far more often someone coming straight back
    // than someone quitting, so hold the seat rather than dropping it. Lobbies
    // and finished games have nothing to hold — leaving those costs nothing.
    const player = game.players.find((p) => p.id === playerId);
    if (game.phase === GamePhase.Playing && player?.connected) {
      player.connected = false;
      broadcastToRoom(roomCode, {
        type: "PLAYER_LEFT",
        payload: { playerId },
      });
      sendStateToAll(roomCode);
      cancelSeatHold(playerId);
      seatHoldTimers.set(
        playerId,
        setTimeout(() => {
          seatHoldTimers.delete(playerId);
          const g = roomManager.getRoom(roomCode);
          const p = g?.players.find((x) => x.id === playerId);
          // Back already, or gone some other way (resigned, swept, room ended).
          if (!g || !p || p.connected || g.phase !== GamePhase.Playing) return;
          dropPlayer(roomCode, playerId);
        }, SEAT_HOLD_MS),
      );
      return;
    }

    dropPlayer(roomCode, playerId);
  }

  /** Leaving on purpose: give the seat up now rather than holding it. */
  function handleLeaveRoom(ws: GameWebSocket): void {
    const { playerId, roomCode } = ws.data;
    if (!playerId || !roomCode) return;
    if (playerSockets.get(playerId) === ws) playerSockets.delete(playerId);
    // Detach first, so the close that follows has nothing left to act on.
    ws.data.playerId = null;
    ws.data.roomCode = null;
    cancelSeatHold(playerId);
    dropPlayer(roomCode, playerId);
  }

  function cancelSeatHold(playerId: string): void {
    const timer = seatHoldTimers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      seatHoldTimers.delete(playerId);
    }
  }

  /** Take a player out of their room for good and tell the table. */
  function dropPlayer(roomCode: string, playerId: string): void {
    const game = roomManager.getRoom(roomCode);
    if (!game) return;
    // Already out — a restored room's sweep can get there first.
    if (!game.players.some((p) => p.id === playerId)) return;

    const turnPlayerBefore = game.turn?.playerId;
    roomManager.getEngine().removePlayer(game, playerId);
    broadcastToRoom(roomCode, {
      type: "PLAYER_LEFT",
      payload: { playerId },
    });
    sendStateToAll(roomCode);
    // Leaving can hand the turn to someone else (or to a bot), and with
    // one player left it ends the game outright.
    checkTurnChanged(roomCode, turnPlayerBefore);
    checkGameEnd(roomCode, "resign");
    checkBotTurn(roomCode);

    // End game if only bots remain (with grace period for reconnection)
    if (game.phase === GamePhase.Playing) {
      const connectedHumans = game.players.filter(
        (p) => p.connected && !p.isBot,
      );
      if (connectedHumans.length === 0 && !autoEndTimers.has(roomCode)) {
        const timer = setTimeout(() => {
          autoEndTimers.delete(roomCode);
          const g = roomManager.getRoom(roomCode);
          if (!g || g.phase !== GamePhase.Playing) return;
          const stillNoHumans = g.players.filter(
            (p) => p.connected && !p.isBot,
          );
          if (stillNoHumans.length === 0) {
            g.phase = GamePhase.Finished;
            g.winner = g.players.find((p) => p.connected)?.id ?? null;
            sendStateToAll(roomCode);
            checkGameEnd(roomCode, "resign");
          }
        }, 5000);
        autoEndTimers.set(roomCode, timer);
      }
    }
  }

  // Developer Tools Handlers
  function handleDevInjectCard(
    ws: GameWebSocket,
    cardType: any,
    targetPlayerId: string,
    colors?: any[],
  ): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    const card = devTools.createCard(cardType, { colors });
    devTools.injectCard(game, targetPlayerId, card);

    sendStateToAll(roomCode);
    console.log(
      `[DevTools] Injected ${cardType} card for player ${targetPlayerId}`,
    );
  }

  function handleDevGiveCompleteSet(
    ws: GameWebSocket,
    color: any,
    targetPlayerId: string,
  ): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    devTools.giveCompleteSet(game, targetPlayerId, color);

    // Check for win after giving a complete set
    const player = game.players.find((p) => p.id === targetPlayerId);
    if (player) {
      roomManager.getEngine().checkWin(game, player);
    }

    sendStateToAll(roomCode);
  }

  function handleDevGiveBuildings(
    ws: GameWebSocket,
    color: any,
    targetPlayerId: string,
  ): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    devTools.giveBuildings(game, targetPlayerId, color);
    sendStateToAll(roomCode);
  }

  function handleDevSetMoney(
    ws: GameWebSocket,
    amount: number,
    targetPlayerId: string,
  ): void {
    const { roomCode } = ws.data;
    if (!roomCode) throw new Error("Not in a game");

    const game = roomManager.getRoom(roomCode);
    if (!game) throw new Error("Game not found");

    devTools.setMoney(game, targetPlayerId, amount);
    sendStateToAll(roomCode);
  }

  return {
    handlers: {
      open(ws: GameWebSocket) {
        ws.data.playerId = null;
        ws.data.roomCode = null;
        ws.data.spectatingRoom = null;
        ws.data.watchingLobby = false;
        allSockets.add(ws);
        // A new socket has no count yet, changed or not.
        ws.send(onlineCountJson());
        // Sent even when there is no notice: a socket that reconnects after
        // one was cleared has to be told to drop the banner it still shows.
        ws.send(noticeJson());
      },
      message(ws: GameWebSocket, message: string | Buffer) {
        const raw = typeof message === "string" ? message : message.toString();
        handleMessage(ws, raw);
      },
      close(ws: GameWebSocket) {
        handleClose(ws);
        allSockets.delete(ws);
        broadcastPublicRoomsIfChanged();
      },
    },

    /**
     * Kick bot turns back off for rooms restored from a snapshot.
     *
     * A bot turn is a running async loop, not game state, so it does not
     * survive a restart: a room whose snapshot caught it on a bot's turn comes
     * back frozen. Harmless to call for a room whose turn belongs to a human —
     * the bot driver checks and returns.
     */
    resumeBotTurns(roomCodes: string[]): void {
      for (const code of roomCodes) {
        checkBotTurn(code);
      }
    },

    /** Resolves once no bot is moving in `roomCode` (for tests, which have to wait for them). */
    botsIdle(roomCode: string): Promise<void> {
      return botDriver.idle(roomCode);
    },

    stopBroadcasting(): void {
      clearInterval(publicRoomsInterval);
    },
  };
}
