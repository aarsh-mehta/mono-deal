// Keeps a long-lived tab or home-screen app on the build the server is serving.
// A phone can hold one page open for days and never navigate, so the browser's
// own service-worker update check never runs. This asks the server which build
// is live whenever the page starts or comes back to the foreground, and when it
// differs, drops the old worker and its caches and reloads once.

export type UpdateResult = "current" | "reloading" | "already-tried" | "unknown";

export interface UpdateDeps {
  localBuild: string;
  fetchRemote: () => Promise<unknown>;
  getMark: (key: string) => string | null;
  setMark: (key: string, value: string) => void;
  unregisterWorkers: () => Promise<void>;
  clearCaches: () => Promise<void>;
  reload: () => void;
}

const TRIED_KEY = "coopoly-update-target";

function remoteBuildOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const build = (body as { build?: unknown }).build;
  return typeof build === "string" && build.length > 0 ? build : null;
}

export async function checkForUpdate(deps: UpdateDeps): Promise<UpdateResult> {
  let body: unknown;
  try {
    body = await deps.fetchRemote();
  } catch {
    return "unknown";
  }
  const remote = remoteBuildOf(body);
  if (remote === null) return "unknown";
  if (remote === deps.localBuild) return "current";
  // A stale edge cache can keep serving the old page for a moment. Reload once
  // per target build, so that case cannot turn into a reload loop.
  if (deps.getMark(TRIED_KEY) === remote) return "already-tried";
  deps.setMark(TRIED_KEY, remote);
  try {
    await deps.unregisterWorkers();
  } catch {
    // reload anyway
  }
  try {
    await deps.clearCaches();
  } catch {
    // reload anyway
  }
  deps.reload();
  return "reloading";
}

function browserDeps(localBuild: string): UpdateDeps {
  return {
    localBuild,
    fetchRemote: async () => {
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`version ${res.status}`);
      return res.json();
    },
    getMark: (key) => {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setMark: (key, value) => {
      try {
        sessionStorage.setItem(key, value);
      } catch {
        // without storage the guard cannot hold, so the next check may retry
      }
    },
    unregisterWorkers: async () => {
      if (!("serviceWorker" in navigator)) return;
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    },
    clearCaches: async () => {
      if (typeof caches === "undefined") return;
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    },
    reload: () => window.location.reload(),
  };
}

export function startUpdateWatcher(localBuild: string): void {
  if (!localBuild || localBuild === "dev") return;
  const deps = browserDeps(localBuild);
  let running = false;
  const run = () => {
    if (running || !navigator.onLine) return;
    running = true;
    void checkForUpdate(deps).finally(() => {
      running = false;
    });
  };
  run();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") run();
  });
  window.addEventListener("online", run);
  window.addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) run();
  });
}
