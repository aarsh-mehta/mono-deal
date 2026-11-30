import { describe, expect, test } from "bun:test";
import type { StateStorage } from "zustand/middleware";
import { skipUnchangedWrites } from "./skip-unchanged-writes";

function countingStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  const storage: StateStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      writes.push(key);
      data.set(key, value);
    },
    removeItem: (key) => void data.delete(key),
  };
  return { storage, data, writes };
}

describe("skipUnchangedWrites", () => {
  test("a repeated identical write reaches the storage once", () => {
    const { storage, writes } = countingStorage();
    const wrapped = skipUnchangedWrites(storage);
    for (let i = 0; i < 50; i++) wrapped.setItem("k", "same");
    expect(writes).toEqual(["k"]);
  });

  test("a changed value is written, and so is a change back", () => {
    const { storage, data, writes } = countingStorage();
    const wrapped = skipUnchangedWrites(storage);
    wrapped.setItem("k", "a");
    wrapped.setItem("k", "b");
    wrapped.setItem("k", "a");
    expect(writes).toEqual(["k", "k", "k"]);
    expect(data.get("k")).toBe("a");
  });

  test("a value read from the storage counts as written", () => {
    const { storage, writes } = countingStorage({ k: "stored" });
    const wrapped = skipUnchangedWrites(storage);
    expect(wrapped.getItem("k")).toBe("stored");
    wrapped.setItem("k", "stored");
    expect(writes).toEqual([]);
  });

  test("keys are tracked separately, and removal forgets the value", () => {
    const { storage, writes } = countingStorage();
    const wrapped = skipUnchangedWrites(storage);
    wrapped.setItem("a", "1");
    wrapped.setItem("b", "1");
    wrapped.removeItem("a");
    wrapped.setItem("a", "1");
    expect(writes).toEqual(["a", "b", "a"]);
  });
});
