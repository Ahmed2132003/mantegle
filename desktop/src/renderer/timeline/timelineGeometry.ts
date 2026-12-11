// Pure pixel <-> time math for the timeline. `x` is relative to the visible left edge of the viewport.

export interface Span {
  start: number;
  end: number;
}

export interface TimeView {
  pxPerSec: number;
  scrollLeft: number;
}

export const MIN_PPS = 4;
export const MAX_PPS = 400;
export const DEFAULT_PPS = 60;
/** Very short, empty or inverted items stay selectable. */
export const MIN_ITEM_PX = 8;

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

export const clampZoom = (pps: number): number =>
  Number.isFinite(pps) ? Math.min(MAX_PPS, Math.max(MIN_PPS, pps)) : DEFAULT_PPS;

export const timeToPixel = (t: number, v: TimeView): number => t * v.pxPerSec - v.scrollLeft;

export const pixelToTime = (x: number, v: TimeView): number => (x + v.scrollLeft) / v.pxPerSec;

/** Changes the zoom while the time under `anchorX` stays where it is (as far as scroll >= 0 allows). */
export function zoomAt(v: TimeView, pps: number, anchorX: number): TimeView {
  const pxPerSec = clampZoom(pps);
  const anchor = pixelToTime(anchorX, v);
  return { pxPerSec, scrollLeft: Math.max(0, anchor * pxPerSec - anchorX) };
}

export function visibleRange(v: TimeView, width: number, duration: number): Span {
  const start = Math.max(0, pixelToTime(0, v));
  const end = Math.max(start, pixelToTime(width, v));
  return { start, end: duration > 0 ? Math.max(start, Math.min(duration, end)) : end };
}

/** Smallest "nice" step whose ticks are at least `minPx` apart. */
export function rulerStep(pxPerSec: number, minPx = 64): number {
  return STEPS.find((s) => s * pxPerSec >= minPx) ?? 600;
}

export function rulerTicks(range: Span, step: number): number[] {
  const out: number[] = [];
  for (let i = Math.ceil(range.start / step - 1e-9); i * step <= range.end + 1e-9; i += 1) {
    out.push(Math.round(i * step * 1000) / 1000);
  }
  return out;
}

/** Content-space box of a span; time before zero is cut off. */
export function itemBox(span: Span, pxPerSec: number): { left: number; width: number } {
  const start = Math.max(0, span.start);
  const left = start * pxPerSec;
  return { left, width: Math.max(MIN_ITEM_PX, (span.end - start) * pxPerSec) };
}

export function formatTime(t: number): string {
  const tenths = Math.round(Math.max(0, t) * 10);
  const minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${minutes}:${seconds}`;
}
