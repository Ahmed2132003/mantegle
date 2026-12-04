// Pure time helpers for the live preview: timeline seconds <-> proxy media seconds, frames, loops.

export interface TimeMapping {
  /** Media time (s) of timeline time 0. */
  offset: number;
  /** Media seconds per timeline second. */
  rate: number;
}

export const IDENTITY_MAPPING: TimeMapping = { offset: 0, rate: 1 };

export interface LoopRange {
  start: number;
  end: number;
}

/** Nudge past a frame boundary so a seek does not land on the previous frame. */
const SEEK_EPS = 1e-4;

const finite = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);

export function toMediaTime(t: number, m: TimeMapping = IDENTITY_MAPPING): number {
  return m.offset + Math.max(0, finite(t)) * m.rate;
}

export function toTimelineTime(media: number, m: TimeMapping = IDENTITY_MAPPING): number {
  return Math.max(0, (finite(media, m.offset) - m.offset) / m.rate);
}

/** The range both the timeline and the proxy cover; an unknown side is ignored. */
export function playableDuration(
  timeline: number,
  media: number,
  m: TimeMapping = IDENTITY_MAPPING,
): number {
  const known = [timeline, (media - m.offset) / m.rate].filter((v) => Number.isFinite(v) && v > 0);
  return known.length ? Math.min(...known) : 0;
}

export function frameIndex(t: number, fps: number): number {
  return Math.max(0, Math.floor(finite(t) * fps + 0.01));
}

export function frameTime(index: number, fps: number): number {
  return index <= 0 ? 0 : index / fps + SEEK_EPS;
}

/** Clamps a seek target to [0, last frame]. A duration of 0 means "not known yet". */
export function clampSeek(t: number, duration: number, fps: number): number {
  const low = Math.max(0, finite(t));
  if (duration <= 0) return low;
  return Math.min(low, Math.max(0, duration - 1 / fps + SEEK_EPS));
}

/** Orders and clamps a loop range; null when less than one frame remains. */
export function normalizeLoop(
  loop: LoopRange | null,
  duration: number,
  fps: number,
): LoopRange | null {
  if (!loop || !Number.isFinite(loop.start) || !Number.isFinite(loop.end)) return null;
  const clamp = (v: number) => Math.max(0, Math.min(duration, v));
  const start = clamp(Math.min(loop.start, loop.end));
  const end = clamp(Math.max(loop.start, loop.end));
  return end - start >= 1 / fps - 1e-6 ? { start, end } : null;
}
