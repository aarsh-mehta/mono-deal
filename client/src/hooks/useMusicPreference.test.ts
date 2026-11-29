import { describe, expect, test } from "bun:test";
import type { StateStorage } from "zustand/middleware";
import { createMusicPreferenceStore } from "./useMusicPreference";

/** A storage that outlives the stores made on it, like localStorage does. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: StateStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
  return { storage, data };
}

const KEY = "coopoly-music";

describe("music preference", () => {
  test("a first visit has the music off", () => {
    const { storage } = memoryStorage();
    expect(createMusicPreferenceStore(storage).getState().enabled).toBe(false);
  });

  test("off stays off across reloads, however often the app starts", () => {
    const { storage } = memoryStorage();
    createMusicPreferenceStore(storage).getState().setEnabled(false);
    for (let reload = 0; reload < 3; reload++) {
      expect(createMusicPreferenceStore(storage).getState().enabled).toBe(false);
    }
  });

  test("pressing pause after play is remembered", () => {
    const { storage } = memoryStorage();
    const first = createMusicPreferenceStore(storage);
    first.getState().setEnabled(true);
    first.getState().setEnabled(false);
    expect(createMusicPreferenceStore(storage).getState().enabled).toBe(false);
  });

  test("pressing play is remembered too", () => {
    const { storage } = memoryStorage();
    createMusicPreferenceStore(storage).getState().setEnabled(true);
    expect(createMusicPreferenceStore(storage).getState().enabled).toBe(true);
  });

  test("a missing, old or damaged entry reads as off, never as on", () => {
    const entries = [
      JSON.stringify({ state: {}, version: 0 }),
      JSON.stringify({ state: { enabled: "true" }, version: 0 }),
      JSON.stringify({ state: { enabled: 1 }, version: 0 }),
      JSON.stringify({ version: 0 }),
      "null",
      "not json",
    ];
    for (const entry of entries) {
      const { storage } = memoryStorage({ [KEY]: entry });
      expect(createMusicPreferenceStore(storage).getState().enabled).toBe(false);
    }
  });

  test("only the choice is stored", () => {
    const { storage, data } = memoryStorage();
    createMusicPreferenceStore(storage).getState().setEnabled(true);
    expect(JSON.parse(data.get(KEY)!).state).toEqual({ enabled: true });
  });
});
