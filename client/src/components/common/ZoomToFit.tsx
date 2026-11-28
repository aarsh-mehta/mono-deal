import type { ReactNode } from "react";
import { useViewportSize } from "../../hooks/useViewportSize";
import { computeZoomScale } from "../../utils/zoom-scale";

/** Height of the maintenance banner, which the game screen gives up. */
function noticeHeight(): number {
  if (typeof document === "undefined") return 0;
  const raw = document.documentElement.style.getPropertyValue("--notice-height");
  return parseFloat(raw) || 0;
}

interface ZoomToFitProps {
  /** The smallest size the children are laid out for, in CSS px. */
  minW: number;
  minH: number;
  /** Never scale below this (default 0.5). */
  floor?: number;
  children: ReactNode;
}

/**
 * Fills its positioned parent and, when the window is smaller than
 * `minW` x `minH`, lays the children out at that size and scales them down
 * to fit: an automatic version of the browser's zoom-out. At or above the
 * minimum the scale is exactly 1 and nothing changes.
 *
 * A transform makes the subtree the containing block for `position: fixed`
 * descendants, so dialogs, sheets and toasts must be rendered outside it.
 */
export function ZoomToFit({ minW, minH, floor, children }: ZoomToFitProps) {
  const { w, h } = useViewportSize();
  const s = computeZoomScale({
    viewportW: w,
    viewportH: h - noticeHeight(),
    minW,
    minH,
    floor,
  });

  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <div
        data-zoom-scale={s}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: `${100 / s}%`,
          height: `${100 / s}%`,
          transform: s === 1 ? undefined : `scale(${s})`,
          transformOrigin: "0 0",
        }}
      >
        {children}
      </div>
    </div>
  );
}
