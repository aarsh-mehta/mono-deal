import { useRef, useCallback, useEffect } from "react";
import type { ServerMessage } from "../types/game";

type MessageHandler = (message: ServerMessage) => void;

/**
 * Where the game server's WebSocket lives. Empty means "the page's own host",
 * which is right when one server serves both the site and the game (Docker,
 * local dev through the Vite proxy). Set `VITE_WS_URL` at build time, for
 * example `wss://my-game.fly.dev/ws`, when the site is hosted on a different
 * origin from the server — static hosts cannot proxy a WebSocket.
 */
const WS_URL: string = import.meta.env.VITE_WS_URL ?? "";

/** How long a socket gets to answer a re-join before it is written off. */
const PROBE_TIMEOUT_MS = 4000;

/**
 * How often a socket sitting in a game is asked "where are we?". Nothing else
 * tells a phone that its connection died while the page stayed in front: no
 * `close` fires for a connection that simply stopped delivering, so a missed
 * update (it is your turn, and the screen has not heard) would stay missed
 * until the page was reloaded.
 */
const HEARTBEAT_MS = 10_000;

export function useWebSocket(
  onMessage: MessageHandler,
  onOpen?: () => void,
  /** True while the page is somewhere that should be hearing from the server (a room or a game). */
  shouldBeListening?: () => boolean,
) {
  const wsRef = useRef<WebSocket | null>(null);
  const handlersRef = useRef<MessageHandler>(onMessage);
  const onOpenRef = useRef<(() => void) | undefined>(onOpen);
  const listeningRef = useRef<(() => boolean) | undefined>(shouldBeListening);
  useEffect(() => {
    handlersRef.current = onMessage;
  }, [onMessage]);
  useEffect(() => {
    listeningRef.current = shouldBeListening;
  }, [shouldBeListening]);
  useEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);

  const connectRef = useRef<() => void>(() => {});
  // When the last message arrived (performance.now()). A socket that has
  // stopped delivering looks exactly like one that is merely quiet, so this is
  // what the foreground probe below measures against.
  const lastMessageAtRef = useRef(0);

  const connect = useCallback(() => {
    // A socket still connecting counts: this can be called while the 2 s
    // reconnect timer is pending, and a second socket would then be opened
    // beside the first.
    const state = wsRef.current?.readyState;
    if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(WS_URL || `${protocol}//${window.location.host}/ws`);

    ws.onopen = () => {
      onOpenRef.current?.();
    };

    ws.onmessage = (event) => {
      lastMessageAtRef.current = performance.now();
      try {
        const msg = JSON.parse(event.data) as ServerMessage;
        handlersRef.current(msg);
      } catch {
        console.error("Failed to parse WebSocket message");
      }
    };

    ws.onclose = () => {
      setTimeout(() => connectRef.current(), 2000);
    };

    wsRef.current = ws;
  }, []);

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  /** True when the message went out; false when there was no open connection to send it on. */
  const send = useCallback((data: Record<string, unknown>): boolean => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(data));
      return true;
    }
    return false;
  }, []);

  const disconnect = useCallback(() => {
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      wsRef.current?.close();
    };
  }, []);

  // Coming back to the app is when a socket that died while we were away has
  // to be noticed. A phone that slept or a network that changed leaves it
  // looking open with nothing arriving, and no `close` fires for that, so the
  // table would sit on stale state until the player refreshed.
  useEffect(() => {
    let probe: ReturnType<typeof setTimeout> | undefined;
    const stopProbe = () => {
      clearTimeout(probe);
      probe = undefined;
    };

    const resync = () => {
      // One probe at a time; a newer event restarts it.
      stopProbe();
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        connect();
        return;
      }
      // Nobody is looking, and the next visibilitychange resyncs anyway.
      if (document.visibilityState !== "visible") return;

      // The same re-join a fresh connection sends: the server answers it with
      // the current state, which also makes it the question "is anyone there?".
      onOpenRef.current?.();
      const probedAt = performance.now();
      probe = setTimeout(() => {
        probe = undefined;
        // Anything received since then proves the socket delivers. The socket
        // may also have been replaced already, and that one is not ours to drop.
        if (lastMessageAtRef.current > probedAt || wsRef.current !== ws) return;
        // Dead. Closing it is not enough: the close handshake needs the other
        // end's reply, and the browser waits a minute for one that never comes
        // before it fires `onclose`, so waiting for that would leave the table
        // stale for just as long. Cut the socket loose and reconnect now.
        ws.onopen = ws.onmessage = ws.onclose = null;
        ws.close();
        wsRef.current = null;
        connect();
      }, PROBE_TIMEOUT_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") resync();
      else stopProbe();
    };

    // A page brought back from Safari's back-forward cache keeps its memory and
    // its dead socket, and does not always report itself visible again.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) resync();
    };

    // The heartbeat: while somewhere that should be hearing from the server,
    // ask it where things are. The answer is the current state, so a connection
    // that went quiet is cut and replaced within seconds, and an update that
    // never arrived is made up for.
    let beat: ReturnType<typeof setTimeout> | undefined;
    const heartbeat = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (!listeningRef.current?.()) return;
      const ws = wsRef.current;
      if (
        !ws ||
        ws.readyState === WebSocket.CLOSED ||
        ws.readyState === WebSocket.CLOSING
      ) {
        connect();
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      clearTimeout(beat);
      const askedAt = performance.now();
      ws.send(JSON.stringify({ type: "SYNC" }));
      beat = setTimeout(() => {
        beat = undefined;
        if (lastMessageAtRef.current > askedAt || wsRef.current !== ws) return;
        // Same as the foreground probe: cut it loose and reconnect now.
        ws.onopen = ws.onmessage = ws.onclose = null;
        ws.close();
        wsRef.current = null;
        connect();
      }, PROBE_TIMEOUT_MS);
    }, HEARTBEAT_MS);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", resync);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", resync);
      window.removeEventListener("pageshow", onPageShow);
      clearInterval(heartbeat);
      clearTimeout(beat);
      stopProbe();
    };
  }, [connect]);

  return { connect, send, disconnect };
}
