import { useCallback, useEffect, useRef } from "react";

/**
 * A function with a fixed identity that always calls the latest `fn`.
 *
 * Handlers that close over changing props (the table's drop handlers are
 * rebuilt on every render) would otherwise change identity each time and
 * defeat `React.memo` on whatever receives them. The wrapper never changes,
 * so the child stays memoised, yet an event always reaches the newest
 * closure: `fn` is stored after each commit, before any user event can fire.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic over any signature
export function useLatestCallback<A extends any[], R>(
  fn: ((...args: A) => R) | undefined,
): (...args: A) => R | undefined {
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current?.(...args), []);
}
