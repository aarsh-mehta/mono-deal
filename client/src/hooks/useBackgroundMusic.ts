import { useEffect, useRef, useState, useCallback } from "react";
import { useMusicPreference } from "./useMusicPreference";

const MUSIC_TRACKS = [
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-1-469423.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-10-469436.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-2-469424.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-3-469425.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-4-469426.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-5-469428.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-6-469429.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-7-469430.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-8-469431.mp3",
  "/api/assets/mp3/soundtracks/casino-vip-music-minimal-casino-background-9-469435.mp3",
];

/**
 * A fraction of a second of silence as a WAV data URI. Played inside the tap
 * that starts the music so the audio element counts as user-activated: iOS
 * Safari only lets an element play when its first play() ran inside a gesture,
 * and the real track is not ready until its download has finished.
 */
function silentWavUri(): string {
  const samples = 800; // 0.1 s of 8-bit mono at 8 kHz
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) =>
    [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(128, 44); // 8-bit silence sits at the midpoint
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

// The music used to be fetched whole and run through decodeAudioData, which
// holds every decoded track as raw float PCM: 65-100 MB for one 3-5 minute
// track, cached forever, so a long session climbed past 1 GB and each new
// track froze the page while it decoded. The tracks now play through an
// <audio> element, which decodes as it goes and keeps only compressed data
// (one track's file, 6-9 MB, at a time).
//
// The file still goes through a blob: URL instead of the network URL. iOS
// Safari will not play media from a server unless it honours Range requests,
// and the live site reaches this server through a rewrite that was never
// checked for that; a blob is served to the element locally.
//
// The element is routed through a GainNode because iOS ignores
// HTMLMediaElement.volume, which would play the music at full volume.

export function useBackgroundMusic() {
  const ctxRef = useRef<AudioContext | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const gainRef = useRef<GainNode | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTrackIndex, setCurrentTrackIndex] = useState(() =>
    Math.floor(Math.random() * MUSIC_TRACKS.length),
  );
  const [volume, setVolume] = useState(0.3);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  // The player's saved choice. Off by default; see useMusicPreference.
  const wantsMusic = useMusicPreference((s) => s.enabled);

  // The track loaded into the element: its network URL and the blob: URL (or
  // the network URL itself when the download fell back to streaming).
  const loadedRef = useRef<{ url: string; src: string } | null>(null);
  const fetchRef = useRef<AbortController | null>(null);

  // Stable ref so callbacks always see the latest track index.
  const trackIndexRef = useRef(currentTrackIndex);
  trackIndexRef.current = currentTrackIndex;

  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  // Between a start request and the track actually playing, so a second
  // request (create + join both start the music) does not begin another load.
  const startingRef = useRef(false);

  // Generation counter — incremented every time playTrack is called.
  // After the async load, we bail out if the generation has changed,
  // preventing a superseded call from starting a track.
  const playGenRef = useRef(0);

  // ── helpers ──────────────────────────────────────────────────────

  const getOrCreateAudio = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio();
    audio.preload = "auto";
    // When the track ends naturally, advance to the next one.
    audio.onended = () => {
      setCurrentTrackIndex((prev) => (prev + 1) % MUSIC_TRACKS.length);
    };
    audioRef.current = audio;

    try {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      gain.gain.value = volumeRef.current;
      ctx.createMediaElementSource(audio).connect(gain);
      gain.connect(ctx.destination);
      ctxRef.current = ctx;
      gainRef.current = gain;
    } catch {
      // No Web Audio, or the element cannot be routed: play it directly.
      audio.volume = volumeRef.current;
    }
    return audio;
  }, []);

  /** Release the blob behind the loaded track. */
  const releaseLoaded = useCallback(() => {
    const loaded = loadedRef.current;
    loadedRef.current = null;
    if (loaded && loaded.src.startsWith("blob:")) URL.revokeObjectURL(loaded.src);
  }, []);

  /** Start playback of `trackUrl` from `offset` seconds. */
  const playTrack = useCallback(
    async (trackUrl: string, offset = 0) => {
      const first = !audioRef.current;
      const audio = getOrCreateAudio();
      // Not awaited: the tap that got us here is the only moment iOS lets the
      // context start, and nothing below needs it running yet.
      if (ctxRef.current?.state === "suspended") void ctxRef.current.resume();
      if (first) {
        audio.src = silentWavUri();
        audio.play().catch(() => {});
      }

      // Capture a generation token. If another playTrack call fires
      // while we await the download, our token will be stale and we bail
      // out — preventing two tracks playing at once.
      const gen = ++playGenRef.current;
      fetchRef.current?.abort();
      audio.pause();
      startingRef.current = true;

      try {
        let src = loadedRef.current?.url === trackUrl ? loadedRef.current.src : null;
        let fresh = false;
        if (!src) {
          const abort = new AbortController();
          fetchRef.current = abort;
          try {
            const resp = await fetch(trackUrl, { signal: abort.signal });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            src = URL.createObjectURL(await resp.blob());
            fresh = true;
          } catch (err) {
            if (abort.signal.aborted) return;
            // The download failed; let the element stream the file itself.
            console.log("Music download failed, streaming instead:", err);
            src = trackUrl;
          }
        }

        // Stale call — a newer playTrack superseded us during the await.
        if (gen !== playGenRef.current) {
          if (fresh && src) URL.revokeObjectURL(src);
          return;
        }

        if (loadedRef.current?.src !== src) {
          const previous = loadedRef.current;
          loadedRef.current = { url: trackUrl, src };
          audio.src = src;
          // Only now: the element let go of the old blob when it took the new
          // source.
          if (previous?.src.startsWith("blob:")) URL.revokeObjectURL(previous.src);
        }
        if (offset > 0) {
          // Seeking before the metadata is in is ignored by some browsers.
          const seek = () => {
            audio.currentTime = offset;
          };
          if (audio.readyState >= 1) seek();
          else audio.addEventListener("loadedmetadata", seek, { once: true });
        }
        await audio.play();
        if (gen !== playGenRef.current) return;
        startingRef.current = false;
        setIsPlaying(true);
      } catch (err) {
        if (gen !== playGenRef.current) return;
        console.log("Music playback failed:", err);
        startingRef.current = false;
        setIsPlaying(false);
      }
    },
    [getOrCreateAudio],
  );

  /** Pause, keeping the position so resume() carries on from it. */
  const pause = useCallback(() => {
    playGenRef.current++; // a download still in flight must not start playing
    fetchRef.current?.abort();
    startingRef.current = false;
    audioRef.current?.pause();
  }, []);

  /** Play the current track: from where it paused if it is the loaded one. */
  const resume = useCallback(() => {
    const url = MUSIC_TRACKS[trackIndexRef.current];
    const audio = audioRef.current;
    if (audio && loadedRef.current?.url === url && !audio.ended) {
      const gen = ++playGenRef.current;
      startingRef.current = true;
      if (ctxRef.current?.state === "suspended") void ctxRef.current.resume();
      audio.play().then(
        () => {
          if (gen !== playGenRef.current) return;
          startingRef.current = false;
          setIsPlaying(true);
        },
        () => {
          if (gen !== playGenRef.current) return;
          startingRef.current = false;
          setIsPlaying(false);
        },
      );
    } else {
      playTrack(url, 0);
    }
  }, [playTrack]);

  // ── volume ───────────────────────────────────────────────────────

  useEffect(() => {
    if (gainRef.current) {
      gainRef.current.gain.value = volume;
    } else if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  // ── track changes ────────────────────────────────────────────────

  const prevTrackRef = useRef(currentTrackIndex);
  useEffect(() => {
    if (prevTrackRef.current === currentTrackIndex) return;
    prevTrackRef.current = currentTrackIndex;

    if (isPlayingRef.current || startingRef.current) {
      // Playing → switch to the new track from the start.
      playTrack(MUSIC_TRACKS[currentTrackIndex], 0);
    }
  }, [currentTrackIndex, playTrack]);

  // ── visibility: pause when hidden, resume when visible ───────────

  useEffect(() => {
    let wasPlaying = false;

    const onHide = () => {
      if (!isPlayingRef.current) return;
      wasPlaying = true;
      pause();
      setIsPlaying(false);
    };

    const onShow = () => {
      if (!wasPlaying) return;
      wasPlaying = false;
      // Switched off in between (another tab, say): stay off.
      if (useMusicPreference.getState().enabled) resume();
    };

    const onVisibility = () => {
      if (document.hidden) onHide();
      else onShow();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onHide);
    window.addEventListener("focus", onShow);
    window.addEventListener("pagehide", onHide);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onHide);
      window.removeEventListener("focus", onShow);
      window.removeEventListener("pagehide", onHide);
    };
  }, [pause, resume]);

  // ── cleanup on unmount ───────────────────────────────────────────

  useEffect(() => {
    return () => {
      pause();
      const audio = audioRef.current;
      if (audio) {
        audio.onended = null;
        audio.removeAttribute("src");
        audio.load();
        audioRef.current = null;
      }
      releaseLoaded();
      if (ctxRef.current) {
        ctxRef.current.close().catch(() => {});
        ctxRef.current = null;
      }
      gainRef.current = null;
    };
  }, [pause, releaseLoaded]);

  // ── public API ───────────────────────────────────────────────────

  /**
   * Called from taps that begin a game (create, join, start). Plays only when
   * the player has music switched on: those taps are not a request for it.
   */
  const startMusic = useCallback(() => {
    if (!useMusicPreference.getState().enabled) return;
    if (isPlayingRef.current || startingRef.current) return; // already playing
    playTrack(MUSIC_TRACKS[trackIndexRef.current], 0);
  }, [playTrack]);

  // Music is on but not playing: a reload, or a tab the browser would not
  // let play yet. Start it with the next tap, which is the earliest a
  // browser allows sound.
  useEffect(() => {
    if (!wantsMusic || isPlaying) return;
    const onGesture = () => startMusic();
    const events = ["click", "touchend", "keydown"] as const;
    for (const e of events) {
      window.addEventListener(e, onGesture, { capture: true, once: true });
    }
    return () => {
      for (const e of events) window.removeEventListener(e, onGesture, true);
    };
  }, [wantsMusic, isPlaying, startMusic]);

  /** The play/pause button. Pressing it is the player's choice, and it stays. */
  const toggleMusic = useCallback(() => {
    const { setEnabled } = useMusicPreference.getState();
    if (isPlayingRef.current) {
      // Pause — the element keeps its position so we can resume.
      setEnabled(false);
      pause();
      setIsPlaying(false);
    } else {
      setEnabled(true);
      resume();
    }
  }, [pause, resume]);

  const nextTrack = useCallback(() => {
    audioRef.current?.pause(); // silence the old track immediately
    setCurrentTrackIndex((prev) => (prev + 1) % MUSIC_TRACKS.length);
  }, []);

  const previousTrack = useCallback(() => {
    audioRef.current?.pause();
    setCurrentTrackIndex(
      (prev) => (prev - 1 + MUSIC_TRACKS.length) % MUSIC_TRACKS.length,
    );
  }, []);

  return {
    isPlaying,
    toggleMusic,
    nextTrack,
    previousTrack,
    startMusic,
    volume,
    setVolume,
    currentTrackIndex,
    totalTracks: MUSIC_TRACKS.length,
  };
}
