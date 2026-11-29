import { useLayoutEffect, useState, type RefObject } from "react";

export interface ElementSize {
  w: number;
  h: number;
}

/**
 * The layout size, in CSS px, of the element `ref` points at, kept current by
 * a ResizeObserver. It is the box the element actually has, so anything that
 * shrinks it (safe-area insets, a banner, future chrome) is accounted for
 * without the caller knowing about it. Layout size ignores transforms, so an
 * element can be scaled by its own state without feeding back into it.
 *
 * `null` until the first measurement. That happens in a layout effect, so a
 * component that renders its content only once it has a size never paints
 * without one.
 */
export function useElementSize(
  ref: RefObject<HTMLElement | null>,
): ElementSize | null {
  const [size, setSize] = useState<ElementSize | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = (w: number, h: number) =>
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));

    apply(el.clientWidth, el.clientHeight);

    // The observer reports only when the box changes, never for gestures.
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const { width, height } = entries[entries.length - 1].contentRect;
        apply(width, height);
      });
      observer.observe(el);
      return () => observer.disconnect();
    }
    const onResize = () => apply(el.clientWidth, el.clientHeight);
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, [ref]);

  return size;
}
