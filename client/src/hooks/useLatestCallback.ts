import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A function with a fixed identity that always calls the latest `fn`.
 *
 * Handlers that close over changing props (the table's drop handlers are
 * rebuilt on every render) would otherwise change identity each time and
 * defeat `React.memo` on whatever receives them. The wrapper never changes,
 * so the child stays memoised, yet an event always reaches the newest
 * closure: `fn` is stored in a layout effect, which runs inside the commit,
 * before the browser paints and so before any user event can fire. It is not
 * assigned during render, because a render React throws away (a concurrent
 * render, a Suspense retry) must not leave its closure behind. The one gap is
 * a layout effect in a child of the caller, which runs before this one and so
 * still sees the previous closure; call the wrapper from events, not from
 * those.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic over any signature
export function useLatestCallback<A extends any[], R>(
  fn: ((...args: A) => R) | undefined,
): (...args: A) => R | undefined {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current?.(...args), []);
}
