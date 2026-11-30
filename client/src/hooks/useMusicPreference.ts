import { create } from "zustand";
import { persist, createJSONStorage, type StateStorage } from "zustand/middleware";

/**
 * Whether the player wants the background music, remembered across visits.
 *
 * Off until the player presses play: a first visit never plays, and nothing
 * else (creating, joining or starting a game, coming back to the tab, a
 * reconnect, a rematch) turns it on behind their back. Once it is on, the
 * player has asked for music, and it starts again at their next tap after a
 * reload, since browsers will not play sound before one.
 */
export interface MusicPreference {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

/** The store, on `storage` (default: localStorage). Tests pass their own. */
export function createMusicPreferenceStore(storage?: StateStorage) {
  return create<MusicPreference>()(
    persist(
      (set) => ({
        enabled: false,
        setEnabled: (enabled) => set({ enabled }),
      }),
      {
        name: "coopoly-music",
        // Without a storage argument this reads `localStorage` lazily; when
        // the browser denies it (private mode), createJSONStorage yields no
        // storage and the choice lasts until the tab closes.
        storage: createJSONStorage(() => storage ?? localStorage),
        partialize: (state) => ({ enabled: state.enabled }),
        // Only an explicit `true` counts, so a missing, old or damaged entry
        // reads as off rather than as music nobody asked for.
        merge: (persisted, current) => ({
          ...current,
          enabled: (persisted as Partial<MusicPreference> | undefined)?.enabled === true,
        }),
      },
    ),
  );
}

export const useMusicPreference = createMusicPreferenceStore();
