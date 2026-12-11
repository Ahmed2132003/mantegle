// Cut markers on the timeline (P30): with an EDL the timeline runs in OUTPUT time (export_timeline
// returns edl.out_duration), so a removed range has no width. Each cut is drawn where it lands: a thin
// line at the output start of the segment that follows it, with the removed source range in the title.
import type { EdlSegment } from '../transcript/edlEdit';

export interface CutMarker {
  /** Output seconds where the cut lands. */
  at: number;
  /** Removed source range that this boundary closes. */
  removed: { start: number; end: number };
}

export const cutMarkerTitle = (m: CutMarker): string =>
  `cut ${m.removed.start.toFixed(2)}–${m.removed.end.toFixed(2)} s`;

/** One marker per gap between kept segments (a gap exists only where source time was removed). */
export function cutMarkers(segments: readonly EdlSegment[] | null): CutMarker[] {
  if (!segments || segments.length === 0) return [];
  const out: CutMarker[] = [];
  let elapsed = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const speed = s.speed ?? 1;
    elapsed += (s.src_out - s.src_in) / speed;
    const next = segments[i + 1];
    if (next && next.src_in > s.src_out) {
      out.push({ at: elapsed, removed: { start: s.src_out, end: next.src_in } });
    }
  }
  return out;
}

export interface CutMarkersProps {
  segments: readonly EdlSegment[] | null;
  pxPerSec: number;
}

export function CutMarkers({ segments, pxPerSec }: CutMarkersProps) {
  const markers = cutMarkers(segments);
  if (markers.length === 0) return null;
  return (
    <>
      {markers.map((m, i) => (
        <div
          key={`${m.at}-${i}`}
          data-testid={`timeline-cut-${i}`}
          title={cutMarkerTitle(m)}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: m.at * pxPerSec,
            width: 2,
            background: 'var(--color-danger, #d33)',
            pointerEvents: 'auto',
          }}
        />
      ))}
    </>
  );
}
