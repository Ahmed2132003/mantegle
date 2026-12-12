import { composedLayout } from '../../engine-ts/timeline';
import type { Timeline } from '../../engine-ts/timeline';

/** The ruler and edit commands use placed seconds. The preview uses composed seconds.
 * In an overlap, a preview-driven seek selects the incoming clip's position on the ruler.
 */
export function playheadMapping(timeline: Timeline | null) {
  const track = timeline?.tracks.find((tr) => tr.kind === 'video' && tr.clips.length)
    ?? timeline?.tracks.find((tr) => tr.clips.length);
  const breaks = track ? composedLayout(track).clips.filter((row) => row.transition) : [];
  return {
    toPreview(t: number): number {
      let shift = 0;
      for (const row of breaks) {
        if (t + 1e-9 < row.clip.start) break;
        shift = row.clip.start - row.start;
      }
      return Math.max(0, t - shift);
    },
    toRuler(t: number): number {
      let shift = 0;
      for (const row of breaks) {
        if (t + 1e-9 < row.start) break;
        shift = row.clip.start - row.start;
      }
      return t + shift;
    },
  };
}
