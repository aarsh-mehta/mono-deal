/**
 * Reuse the parts of `next` that did not change from `prev`.
 *
 * Every server update arrives as freshly parsed JSON, so every card, bank and
 * property set is a new object even when nothing about it changed, and a
 * memoised component never sees an equal prop. This walks both trees and
 * returns `next` with each unchanged subtree replaced by the object `prev`
 * already had, so unchanged parts keep their identity (and `memo`, `useMemo`
 * and effect dependencies work on them) while changed parts, and everything
 * above them, are new.
 *
 * Only plain JSON is compared: objects, arrays and primitives. The result is
 * deep-equal to `next` and never aliases `next`'s children where `prev` has an
 * equal one. Neither argument is modified.
 */
export function shareStructure<T>(prev: unknown, next: T): T {
  if (prev === next) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next;
    let same = prev.length === next.length;
    const out = next.map((item, i) => {
      const shared = shareStructure(prev[i], item);
      if (shared !== prev[i]) same = false;
      return shared;
    });
    return (same ? prev : out) as T;
  }
  if (isPlainObject(next)) {
    if (!isPlainObject(prev)) return next;
    const keys = Object.keys(next);
    let same = Object.keys(prev).length === keys.length;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (!(key in prev)) same = false;
      const shared = shareStructure(prev[key], next[key]);
      if (shared !== prev[key]) same = false;
      out[key] = shared;
    }
    return (same ? prev : out) as T;
  }
  return next;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
