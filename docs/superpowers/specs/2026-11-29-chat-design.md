# Room chat (text only)

Status: approved by the owner in conversation; short design for a small change.

## Why

Friends who share a room code want to talk while they play. The owner first
asked for audio talk and chat, then chose text chat only. The audience is
friends, not strangers, so there is no moderation.

## Goals

- Players in a room can send each other short text messages in the lobby, at the
  table and on the end screen.
- A player who reconnects or reloads gets the recent messages back.
- Chat never slows the table or takes room from the cards on a phone.

## Non-goals

Voice; reactions or emoji pickers; muting, reporting or a swear filter;
notifications outside the browser tab; spectators reading or writing; messages
kept after the room is gone; bots that chat.

## Anti-goals

- A chat that makes the game table re-render on every message.
- Anything that lets one player flood the room.
- Markup in a message being interpreted (it is plain text).

## Constraints

- Rides the existing WebSocket (`server/src/ws/websocket-handler.ts`,
  `ClientMessage` / `ServerMessage` in `server/src/models/types.ts` and the
  client's copy in `client/src/types/game.ts`); no new server, no new service.
- One Fly machine keeps rooms in memory and snapshots them on shutdown; chat
  history must survive that snapshot (a restart is a deploy).
- The client supports 15 languages (`client/src/i18n/`): every new label goes in
  all of them, machine translated like the earlier strings and marked unverified.
- Do not change the card design.

## Approaches

| | Idea | Trade-off |
| --- | --- | --- |
| A | **Relay over the game's WebSocket** *(chosen)* | Smallest change, no accounts or keys, history lives with the room. Only as reliable as the game connection, which is what players already depend on. |
| B | A hosted chat service | Moderation and history for free, but accounts, keys, cost and a privacy question for a feature this small. |
| C | Peer to peer | Only worth it for voice, which is out. |

## Design (the owner approved these as written)

- **Messages.** Client sends `CHAT_SEND { text }`. The server trims it, removes
  control characters, rejects empty text and text over 200 characters, allows at
  most 5 messages per 10 seconds per player (extra ones are refused with a short
  error, not queued), and sends `CHAT_MESSAGE { id, playerId, name, text, at }` to
  every player of the room. The sender's name is the name of their seat.
- **History.** The last 100 messages stay with the room (not in the client state
  that is sent on every update). A joining or reconnecting player receives them
  as `CHAT_HISTORY`. They carry over rematches and returns to the lobby, are
  included in the room snapshot, and disappear when the room is reaped.
- **Who.** Players of the room only. Spectators of public rooms get nothing.
  Bots never chat.
- **Client.** A Chat button on the lobby, the table and the end screen opens a
  small panel (a bottom sheet on a phone, a popover on desktop) with the
  messages, an input and a send button, and a dot on the button for unread
  messages. Messages render as plain text. The panel exists only while open; the
  messages live in their own store slice, capped at 100, that the table does not
  subscribe to.
- **Text.** Labels (Chat, Type a message, Send, and the rate-limit message) in
  all 15 languages.

## How we know it works

Server tests for the length, control-character and rate limits, delivery to
every player and to nobody else, history on rejoin, history surviving a rematch
and a snapshot restore. A client test for the 100-message cap and the unread
count. A two-player browser check that a message typed by one appears for the
other, and that opening and closing the panel does not re-render the table.

## Left to the builder

Message and panel component structure, exact styling within the existing look,
the error wording, the translations, how the unread count resets, and where the
history is stored on the room object.

## Calls I made (for the owner to check)

- 200 characters, 5 messages per 10 seconds, 100 messages kept.
- Spectators see nothing; bots do not chat.
- Plain text only, no links made clickable.
