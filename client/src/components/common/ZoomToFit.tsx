import { useRef, type ReactNode } from "react";
import { useElementSize } from "../../hooks/useElementSize";
import { computeZoomScale } from "../../utils/zoom-scale";

interface ZoomToFitProps {
  /** The smallest size the children are laid out for, in CSS px. */
  minW: number;
  minH: number;
  /** Never scale below this (default 0.5). */
  floor?: number;
  children: ReactNode;
}

/**
 * Fills its positioned parent and, when that box is smaller than
 * `minW` x `minH`, lays the children out at that size and scales them down
 * to fit: an automatic version of the browser's zoom-out. At or above the
 * minimum the scale is exactly 1 and nothing changes.
 *
 * It fits the box it actually has, not the window, so the safe-area insets,
 * the maintenance banner and any chrome the parent gives up are accounted for
 * without being known here. The children are mounted once that box has been
 * measured (before the first paint), so they are laid out at their final size
 * from the start.
 *
 * A transform makes the subtree the containing block for `position: fixed`
 * descendants, so dialogs, sheets and toasts must be rendered outside it.
 */
export function ZoomToFit({ minW, minH, floor, children }: ZoomToFitProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const box = useElementSize(boxRef);

  const s = box
    ? computeZoomScale({
        viewportW: box.w,
        viewportH: box.h,
        minW,
        minH,
        floor,
      })
    : 1;

  return (
    <div
      ref={boxRef}
      style={{ position: "absolute", inset: 0, overflow: "hidden" }}
    >
      {box && (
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
      )}
    </div>
  );
}
