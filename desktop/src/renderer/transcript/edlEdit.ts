// Transcript editing -> EDL (P30). Pure helpers: no React, no RPC, no project store.
// The engine owns the EDL model (mt/edl.py, P27): an ordered list of SOURCE ranges that are kept and
// played back to back, each at `speed`. Source time that is in no segment is removed. This module turns
// word selections and suggested cuts into that shape, and reads it back for display and the preview.
type Obj = Record<string, unknown>;

export interface EdlSegment {
  src_in: number;
  src_out: number;
  speed?: number;
}
export interface EdlLike {
  on?: boolean;
  segments?: unknown;
}
/** A source range that is NOT kept, in source seconds, half-open [start, end). */
export interface Removal {
  start: number;
  end: number;
}
export interface TranscriptWord {
  start: number;
  end: number;
  text: string;
}
/** One row of the suggested-cuts review list. */
export interface SuggestedCut {
  start: number;
  end: number;
  reason: string;
  confidence: number;
  detail?: string;
}
export interface ReviewItem {
  cut: SuggestedCut;
  accepted: boolean;
}

/** Source seconds; mirrors mt/edl.py MIN_SEGMENT (shorter segments are dropped, not an error). */
export const MIN_SEGMENT = 0.04;
/** Removals shorter than this change nothing, so they are ignored. */
export const MIN_REMOVAL = 0.01;
export const MAX_SPEED = 8;

const EPS = 1e-6;
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** True when the job has no EDL or it is switched off (absent, null, false, {on:false}). */
export function isEdlOff(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === false) return true;
  if (typeof raw !== 'object') return true;
  const o = raw as EdlLike;
  return o.on === false;
}

/**
 * Validates and normalises segments the way mt/edl.py does: reject non-finite numbers, src_in < 0,
 * src_out <= src_in, speeds outside (0, MAX_SPEED] and overlaps; sort by src_in; merge segments that
 * touch exactly at the same speed; drop segments shorter than MIN_SEGMENT. Returns null when the input
 * is invalid (it is never repaired) and [] when nothing is left.
 */
export function normalizeSegments(raw: unknown): EdlSegment[] | null {
  if (!Array.isArray(raw)) return null;
  const out: EdlSegment[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null;
    const o = item as Obj;
    const a = num(o['src_in']);
    const b = num(o['src_out']);
    const speed = o['speed'] === undefined ? 1 : num(o['speed']);
    if (a === null || b === null || speed === null) return null;
    if (a < 0 || b <= a || speed <= 0 || speed > MAX_SPEED) return null;
    out.push({ src_in: a, src_out: b, speed });
  }
  out.sort((x, y) => x.src_in - y.src_in || x.src_out - y.src_out);
  const merged: EdlSegment[] = [];
  for (const seg of out) {
    const last = merged[merged.length - 1];
    if (last && seg.src_in < last.src_out - EPS) return null; // overlap: ambiguous
    if (last && Math.abs(seg.src_in - last.src_out) < EPS && last.speed === seg.speed) {
      last.src_out = seg.src_out;
      continue;
    }
    merged.push({ ...seg });
  }
  return merged.filter((s) => s.src_out - s.src_in >= MIN_SEGMENT - EPS);
}

/** The job's EDL segments, or null when it is off or invalid. */
export function readSegments(job: Obj | null | undefined): EdlSegment[] | null {
  if (!job) return null;
  const raw = job['edl'];
  if (isEdlOff(raw)) return null;
  const segs = normalizeSegments((raw as EdlLike).segments);
  return segs === null || segs.length === 0 ? null : segs;
}

/** Output seconds the segments cover. */
export function segmentsDuration(segments: readonly EdlSegment[]): number {
  return segments.reduce((sum, s) => sum + (s.src_out - s.src_in) / (s.speed ?? 1), 0);
}

/** Source -> output time, or null when that source time is removed. Half-open segments: a time on a
 *  cut belongs to the segment that starts there. */
export function sourceToOutput(segments: readonly EdlSegment[], src: number): number | null {
  if (!Number.isFinite(src) || src < 0) return null;
  let out = 0;
  for (const s of segments) {
    const speed = s.speed ?? 1;
    if (src >= s.src_in - EPS && src < s.src_out - EPS) return out + (src - s.src_in) / speed;
    if (Math.abs(src - s.src_out) < EPS && src >= s.src_in) return out + (s.src_out - s.src_in) / speed;
    out += (s.src_out - s.src_in) / speed;
  }
  return null;
}

/** Output -> source time, or null past the end. */
export function outputToSource(segments: readonly EdlSegment[], t: number): number | null {
  if (!Number.isFinite(t) || t < 0) return null;
  let out = 0;
  for (const s of segments) {
    const speed = s.speed ?? 1;
    const len = (s.src_out - s.src_in) / speed;
    if (t < out + len - EPS) return s.src_in + (t - out) * speed;
    out += len;
  }
  return null;
}

/** Sorted, clamped, merged removals; overlaps collapse into one range. */
export function mergeRemovals(removals: readonly Removal[], duration?: number): Removal[] {
  const clean = removals
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end))
    .map((r) => ({ start: Math.max(0, Math.min(r.start, r.end)), end: Math.max(r.start, r.end) }))
    .filter((r) => r.end - r.start >= MIN_REMOVAL)
    .map((r) => (duration !== undefined ? { start: Math.min(r.start, duration), end: Math.min(r.end, duration) } : r))
    .filter((r) => r.end - r.start >= MIN_REMOVAL)
    .sort((a, b) => a.start - b.start);
  const out: Removal[] = [];
  for (const r of clean) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + EPS) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** The source ranges the segments remove, over a source of `duration` seconds. */
export function segmentsToRemovals(segments: readonly EdlSegment[], duration: number): Removal[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const out: Removal[] = [];
  let cursor = 0;
  for (const s of segments) {
    if (s.src_in > cursor + EPS) out.push({ start: cursor, end: Math.min(s.src_in, duration) });
    cursor = Math.max(cursor, s.src_out);
  }
  if (cursor < duration - EPS) out.push({ start: cursor, end: duration });
  return mergeRemovals(out, duration);
}

/** The complement of the removals: what is kept, at speed 1. */
export function removalsToSegments(duration: number, removals: readonly Removal[]): EdlSegment[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const cuts = mergeRemovals(removals, duration);
  const out: EdlSegment[] = [];
  let cursor = 0;
  for (const r of cuts) {
    if (r.start - cursor >= MIN_SEGMENT - EPS) out.push({ src_in: cursor, src_out: r.start, speed: 1 });
    cursor = Math.max(cursor, r.end);
  }
  if (duration - cursor >= MIN_SEGMENT - EPS) out.push({ src_in: cursor, src_out: duration, speed: 1 });
  return out;
}

/** Adds one removal to the current segments. `segments` empty/null means "keep everything". */
export function addRemoval(
  segments: readonly EdlSegment[] | null,
  duration: number,
  removal: Removal,
): EdlSegment[] {
  const current = segments && segments.length > 0 ? segments : removalsToSegments(duration, []);
  return removalsToSegments(duration, [...segmentsToRemovals(current, duration), removal]);
}

/** Adds several removals in one undoable step (the review list's accept-all). */
export function addRemovals(
  segments: readonly EdlSegment[] | null,
  duration: number,
  removals: readonly Removal[],
): EdlSegment[] {
  const current = segments && segments.length > 0 ? segments : removalsToSegments(duration, []);
  return removalsToSegments(duration, [...segmentsToRemovals(current, duration), ...removals]);
}

/** The source range covered by the words from index `from` to `to` (inclusive); null when empty. */
export function selectionRemoval(
  words: readonly TranscriptWord[],
  from: number,
  to: number,
): Removal | null {
  if (words.length === 0) return null;
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(words.length - 1, Math.max(from, to));
  if (!Number.isInteger(a) || !Number.isInteger(b) || b < a) return null;
  const start = words[a]?.start;
  const end = words[b]?.end;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

/** Parses a words.json (P24) into the words the panel lists; tolerant of junk entries. */
export function parseWords(raw: string | null | undefined): TranscriptWord[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = (data as Obj | null)?.['words'];
  if (!Array.isArray(list)) return [];
  const out: TranscriptWord[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Obj;
    const start = num(o['start']);
    const end = num(o['end']);
    const text = typeof o['text'] === 'string' ? o['text'] : '';
    if (start === null || end === null || end < start || text === '') continue;
    out.push({ start, end, text });
  }
  return out;
}

/** The duration a words.json declares, when it does. */
export function wordsDuration(raw: string | null | undefined): number | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Obj;
    const v = num(d?.['duration']);
    return v !== null && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Rows of the review list from a suggest_cuts result; nothing is accepted until the user says so. */
export function reviewFromSuggestions(result: unknown): ReviewItem[] {
  const cuts = (result as Obj | null)?.['cuts'];
  if (!Array.isArray(cuts)) return [];
  const out: ReviewItem[] = [];
  for (const c of cuts) {
    if (typeof c !== 'object' || c === null) continue;
    const o = c as Obj;
    const start = num(o['start']);
    const end = num(o['end']);
    if (start === null || end === null || end <= start) continue;
    out.push({
      cut: {
        start,
        end,
        reason: typeof o['reason'] === 'string' ? o['reason'] : 'cut',
        confidence: num(o['confidence']) ?? 0,
        detail: typeof o['detail'] === 'string' ? o['detail'] : undefined,
      },
      accepted: false,
    });
  }
  return out.sort((a, b) => a.cut.start - b.cut.start);
}

export function acceptedRemovals(items: readonly ReviewItem[]): Removal[] {
  return items.filter((i) => i.accepted).map((i) => ({ start: i.cut.start, end: i.cut.end }));
}

/** The job value for an edit: segments, or undefined when nothing is cut (the key is removed). */
export function edlValue(segments: readonly EdlSegment[]): { segments: EdlSegment[] } | undefined {
  return segments.length === 0 ? undefined : { segments: segments.map((s) => ({ ...s })) };
}
