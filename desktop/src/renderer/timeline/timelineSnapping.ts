// Deterministic snapping and drag math (seconds).
import type { Span } from './timelineGeometry';

export const SNAP_PX = 8;
export const MIN_LENGTH = 0.05;

export interface SnapTarget {
  time: number;
  kind: 'playhead' | 'cue';
}
export type DragMode = 'move' | 'start' | 'end';

export function snapTargets(playhead: number, cues: readonly number[]): SnapTarget[] {
  return [
    { time: playhead, kind: 'playhead' },
    ...cues.map((time): SnapTarget => ({ time, kind: 'cue' })),
  ];
}

const rank = (s: SnapTarget): number => (s.kind === 'playhead' ? 0 : 1);

/** Negative when `a` (at distance da) wins: nearer, then playhead over cue. */
function compare(a: SnapTarget, da: number, b: SnapTarget, db: number): number {
  if (Math.abs(da - db) > 1e-9) return da - db;
  return rank(a) - rank(b);
}

/** The winning target within `threshold`; remaining ties go to the earlier time. */
export function findSnap(
  t: number,
  targets: readonly SnapTarget[],
  threshold: number,
): SnapTarget | null {
  let best: SnapTarget | null = null;
  for (const s of targets) {
    const d = Math.abs(s.time - t);
    if (d > threshold + 1e-9) continue;
    const c = best ? compare(s, d, best, Math.abs(best.time - t)) : -1;
    if (c < 0 || (c === 0 && best !== null && s.time < best.time)) best = s;
  }
  return best;
}

const round = (v: number): number => Math.round(v * 1e6) / 1e6;

/**
 * The span after dragging `original` by `delta` seconds. Values already outside [0, duration]
 * are not forced back in, but a drag never pushes further out. duration 0 = unknown.
 */
export function dragSpan(
  mode: DragMode,
  original: Span,
  delta: number,
  targets: readonly SnapTarget[],
  threshold: number,
  duration: number,
): Span {
  const low = Math.min(0, original.start);
  const limit = duration > 0 ? Math.max(duration, original.end) : Number.POSITIVE_INFINITY;
  const snapped = (t: number): number => findSnap(t, targets, threshold)?.time ?? t;
  if (mode === 'start') {
    const t = Math.min(snapped(original.start + delta), original.end - MIN_LENGTH);
    return { start: round(Math.max(low, t)), end: original.end };
  }
  if (mode === 'end') {
    const t = Math.max(snapped(original.end + delta), original.start + MIN_LENGTH);
    return { start: original.start, end: round(Math.min(limit, t)) };
  }
  const length = original.end >= original.start ? original.end - original.start : MIN_LENGTH;
  let start = original.start + delta;
  const head = findSnap(start, targets, threshold);
  const tail = findSnap(start + length, targets, threshold);
  const useTail =
    tail !== null &&
    (head === null ||
      compare(tail, Math.abs(tail.time - start - length), head, Math.abs(head.time - start)) < 0);
  if (useTail) start = tail.time - length;
  else if (head) start = head.time;
  start = Math.max(low, Math.min(start, Math.max(low, limit - length)));
  return { start: round(start), end: round(start + length) };
}
