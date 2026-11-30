import { describe, expect, it } from "bun:test";
import { checkForUpdate, type UpdateDeps } from "./app-update.ts";

function makeDeps(over: Partial<UpdateDeps> = {}) {
  const calls: string[] = [];
  const store = new Map<string, string>();
  const deps: UpdateDeps = {
    localBuild: "aaa",
    fetchRemote: async () => ({ build: "aaa" }),
    getMark: (key) => store.get(key) ?? null,
    setMark: (key, value) => void store.set(key, value),
    unregisterWorkers: async () => void calls.push("unregister"),
    clearCaches: async () => void calls.push("clear"),
    reload: () => void calls.push("reload"),
    ...over,
  };
  return { deps, calls, store };
}

describe("checkForUpdate", () => {
  it("does nothing when the server build matches this one", async () => {
    const { deps, calls } = makeDeps();
    expect(await checkForUpdate(deps)).toBe("current");
    expect(calls).toEqual([]);
  });

  it("drops the old worker and caches, then reloads, when the server has a newer build", async () => {
    const { deps, calls } = makeDeps({ fetchRemote: async () => ({ build: "bbb" }) });
    expect(await checkForUpdate(deps)).toBe("reloading");
    expect(calls).toEqual(["unregister", "clear", "reload"]);
  });

  it("does not reload twice for the same build, so a stale edge cache cannot loop", async () => {
    const { deps, calls } = makeDeps({ fetchRemote: async () => ({ build: "bbb" }) });
    await checkForUpdate(deps);
    calls.length = 0;
    expect(await checkForUpdate(deps)).toBe("already-tried");
    expect(calls).toEqual([]);
  });

  it("tries again when an even newer build appears", async () => {
    let remote = "bbb";
    const { deps, calls } = makeDeps({ fetchRemote: async () => ({ build: remote }) });
    await checkForUpdate(deps);
    remote = "ccc";
    calls.length = 0;
    expect(await checkForUpdate(deps)).toBe("reloading");
    expect(calls).toEqual(["unregister", "clear", "reload"]);
  });

  it("stays quiet when the version file cannot be fetched", async () => {
    const { deps, calls } = makeDeps({
      fetchRemote: async () => {
        throw new Error("offline");
      },
    });
    expect(await checkForUpdate(deps)).toBe("unknown");
    expect(calls).toEqual([]);
  });

  it("ignores a version file with no usable build id", async () => {
    for (const body of [null, {}, { build: "" }, { build: 7 }, "html"]) {
      const { deps, calls } = makeDeps({ fetchRemote: async () => body });
      expect(await checkForUpdate(deps)).toBe("unknown");
      expect(calls).toEqual([]);
    }
  });

  it("still reloads when clearing the worker or caches fails", async () => {
    const { deps, calls } = makeDeps({
      fetchRemote: async () => ({ build: "bbb" }),
      unregisterWorkers: async () => {
        throw new Error("denied");
      },
      clearCaches: async () => {
        throw new Error("denied");
      },
    });
    expect(await checkForUpdate(deps)).toBe("reloading");
    expect(calls).toEqual(["reload"]);
  });
});
