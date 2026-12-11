// The preview's view of the EDL (P30): timeline seconds <-> source seconds with the cut ranges skipped.
// The clock asks this map where to play next, so playback jumps over a removed range instead of playing it.
type Obj = Record<string, unknown>;
import { isEdlOff, normalizeSegments, outputToSource, segmentsDuration, sourceToOutput } from '../transcript/edlEdit';
import type { EdlSegment } from '../transcript/edlEdit';

export interface EdlMap {
  readonly segments: readonly EdlSegment[];
  /** Output (timeline) seconds the kept ranges cover. */
  readonly duration: number;
  /** Timeline time -> source time, or null past the end. */
  toSource(t: number): number | null;
  /** Source time -> timeline time, or null when that source time is removed. */
  toTimeline(src: number): number | null;
  /** Where playback should continue from `src`: itself when kept, the next kept range when removed,
   *  null when nothing is kept after it. */
  nextRetained(src: number): number | null;
}

const EPS = 1e-6;

export function createEdlMap(raw: unknown): EdlMap | null {
  if (isEdlOff(raw)) return null;
  const segments = normalizeSegments((raw as { segments?: unknown } | null)?.segments);
  if (segments === null || segments.length === 0) return null;
  const duration = segmentsDuration(segments);
  return {
    segments,
    duration,
    toSource: (t) => outputToSource(segments, t),
    toTimeline: (src) => sourceToOutput(segments, src),
    nextRetained: (src) => {
      if (!Number.isFinite(src) || src < 0) return segments[0]?.src_in ?? null;
      for (const s of segments) {
        if (src < s.src_in - EPS) return s.src_in; // inside a removed range before this segment
        if (src < s.src_out - EPS) return src; // kept
        if (Math.abs(src - s.src_out) < EPS) return src; // on a cut: the next range starts here
      }
      return null; // past the last kept range
    },
  };
}

/** The map for a project job, or null when the job keeps everything (no edl, or edl.on === false). */
export function edlMapFor(job: Obj | null | undefined): EdlMap | null {
  if (!job) return null;
  return createEdlMap(job['edl']);
}
