import type { StateStorage } from "zustand/middleware";

/**
 * A storage that does not write a value it already holds.
 *
 * The game store persists a few settings next to the live game state, and
 * zustand writes the persisted slice after every change to the store, which
 * meant a synchronous localStorage write (and a stringify) for every server
 * update even though none of the saved settings had changed. This remembers
 * the last string it read or wrote for each key and skips an identical write.
 */
export function skipUnchangedWrites(storage: StateStorage): StateStorage {
  const known = new Map<string, string>();
  return {
    getItem: (key) => {
      const value = storage.getItem(key);
      if (typeof value === "string") known.set(key, value);
      return value;
    },
    setItem: (key, value) => {
      if (known.get(key) === value) return;
      known.set(key, value);
      return storage.setItem(key, value);
    },
    removeItem: (key) => {
      known.delete(key);
      return storage.removeItem(key);
    },
  };
}
