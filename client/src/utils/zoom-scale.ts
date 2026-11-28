/**
 * How far to scale a layout designed for `minW` x `minH` down so it fits a
 * `viewportW` x `viewportH` window: never up (at most 1), never below
 * `floor` (default 0.5), since text gets unreadable past that.
 */
export function computeZoomScale({
  viewportW,
  viewportH,
  minW,
  minH,
  floor = 0.5,
}: {
  viewportW: number;
  viewportH: number;
  minW: number;
  minH: number;
  floor?: number;
}): number {
  const fit = Math.min(1, viewportW / minW, viewportH / minH);
  return Math.min(1, Math.max(floor, fit));
}

/**
 * The scale the nearest <ZoomToFit> draws `el` at (1 outside one). Pointer
 * coordinates are in screen px while the layout inside is in unscaled px, so
 * code that turns a pointer delta into a layout offset divides by this.
 */
export function zoomScaleOf(el: Element): number {
  const zoom = el.closest("[data-zoom-scale]");
  return zoom ? Number(zoom.getAttribute("data-zoom-scale")) || 1 : 1;
}
