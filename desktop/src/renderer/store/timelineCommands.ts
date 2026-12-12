// Timeline commands for the project store (P43A): every timeline operation as a ready undo/redo step.
// Each generator returns a {label, mergeKey?, recipe} where `recipe` edits ProjectData through immer, so ProjectStore.edit turns
// it into one undoable command. The maths lives in ../../engine-ts/timeline (the TS mirror of mt/timeline.py); a command never
// re-implements an operation, it only applies it to draft.job.timeline.
import type { Draft } from 'immer';
import * as TL from '../../engine-ts/timeline';
import type { Clip, Timeline } from '../../engine-ts/timeline';

/** The part of ProjectData a timeline command touches: the engine job, which carries cfg["timeline"]. */
export interface TimelineHost {
  job: { timeline?: Timeline | null; [k: string]: unknown };
  [k: string]: unknown;
}

export interface TimelineCommand {
  label: string;
  /** Rapid edits with the same key collapse into one undo step (a drag, a trim nudge). */
  mergeKey?: string;
  recipe: (draft: Draft<TimelineHost>) => void;
}

export interface OpSpec {
  op:
    | 'place'
    | 'trim'
    | 'split'
    | 'move'
    | 'ripple'
    | 'ripple_delete'
    | 'resolve_overlaps'
    | 'snap_move';
  args: Record<string, unknown>;
}

/** Reads the draft's timeline, runs `fn` on a plain copy and writes the result back. A failure throws before anything is
 *  written, so a rejected operation leaves the project (and the undo history) untouched. */
function applyTo(
  draft: Draft<TimelineHost>,
  fn: (timeline: Timeline) => Timeline,
): void {
  const current = draft.job?.timeline;
  if (!current) throw new TL.TimelineError('NO_TIMELINE', 'this project has no timeline yet');
  const before = JSON.stringify(current);
  const next = fn(JSON.parse(JSON.stringify(current)) as Timeline);
  if (JSON.stringify(next) === before) return; // a no-op edit must not create an undo step
  draft.job.timeline = next;
}

export const placeClip = (trackId: string, clip: Clip): TimelineCommand => ({
  label: `Place ${clip.id}`,
  recipe: (d) => applyTo(d, (tl) => TL.place(tl, trackId, clip)),
});

export const trimClip = (clipId: string, side: 'in' | 'out', delta: number): TimelineCommand => ({
  label: `Trim ${clipId} (${side})`,
  mergeKey: `trim:${clipId}:${side}`,
  recipe: (d) => applyTo(d, (tl) => TL.trim(tl, clipId, side, delta)),
});

export const splitClip = (clipId: string, at: number): TimelineCommand => ({
  label: `Split ${clipId}`,
  recipe: (d) => applyTo(d, (tl) => TL.split(tl, clipId, at)),
});

export const moveClip = (clipId: string, start: number, trackId?: string | null): TimelineCommand => ({
  label: `Move ${clipId}`,
  mergeKey: `move:${clipId}`,
  recipe: (d) => applyTo(d, (tl) => TL.move(tl, clipId, start, trackId ?? null)),
});

export const snapMoveClip = (
  clipId: string,
  start: number,
  threshold = 0.15,
  trackId?: string | null,
): TimelineCommand => ({
  label: `Move ${clipId}`,
  mergeKey: `move:${clipId}`,
  recipe: (d) => applyTo(d, (tl) => TL.snapMove(tl, clipId, start, threshold, trackId ?? null)),
});

export const rippleClip = (clipId: string, delta: number): TimelineCommand => ({
  label: `Ripple ${clipId}`,
  mergeKey: `ripple:${clipId}`,
  recipe: (d) => applyTo(d, (tl) => TL.ripple(tl, clipId, delta)),
});

export const rippleDeleteClip = (clipId: string): TimelineCommand => ({
  label: `Delete ${clipId} (close gap)`,
  recipe: (d) => applyTo(d, (tl) => TL.rippleDelete(tl, clipId)),
});

export const resolveOverlapsCommand = (strategy: 'push' | 'trim' | 'drop' = 'push'): TimelineCommand => ({
  label: `Resolve overlaps (${strategy})`,
  recipe: (d) => applyTo(d, (tl) => TL.resolveOverlaps(tl, strategy)),
});

/** One dispatcher for a serialised operation (an RPC payload or a menu entry). */
export function timelineCommand(spec: OpSpec): TimelineCommand {
  const a = spec.args ?? {};
  switch (spec.op) {
    case 'place':
      return placeClip(a.trackId as string, a.clip as Clip);
    case 'trim':
      return trimClip(a.clipId as string, a.side as 'in' | 'out', a.delta as number);
    case 'split':
      return splitClip(a.clipId as string, a.at as number);
    case 'move':
      return moveClip(a.clipId as string, a.start as number, (a.trackId as string | null) ?? null);
    case 'ripple':
      return rippleClip(a.clipId as string, a.delta as number);
    case 'ripple_delete':
      return rippleDeleteClip(a.clipId as string);
    case 'resolve_overlaps':
      return resolveOverlapsCommand((a.strategy as 'push' | 'trim' | 'drop') ?? 'push');
    case 'snap_move':
      return snapMoveClip(
        a.clipId as string,
        a.start as number,
        (a.threshold as number) ?? 0.15,
        (a.trackId as string | null) ?? null,
      );
    default:
      throw new TL.TimelineError('BAD_OP', `unknown timeline operation '${String(spec.op)}'`);
  }
}

/** Persist audio-only lane mute in the job. Lock and selection remain editor state. */
export const setTrackMuted = (trackId: string, muted: boolean): TimelineCommand => ({
  label: muted ? `Mute ${trackId}` : `Unmute ${trackId}`,
  recipe: (d) => applyTo(d, (tl) => {
    const track = TL.findTrack(tl, trackId);
    if (muted) track.muted = true;
    else delete track.muted;
    return tl;
  }),
});
