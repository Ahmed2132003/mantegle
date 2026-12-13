// P44S: reach the timeline by mouse. A project with no timeline gets one from a button, and a media item dropped on a lane
// becomes a clip. The rules live here as pure functions so the panel and the component stay thin; every write is one
// undoable command through projectStore.edit, exactly like the P43A commands.
import type { Draft } from 'immer';
import * as TL from '../../engine-ts/timeline';
import type { Clip, Timeline, Track, TrackKind } from '../../engine-ts/timeline';
import type { MediaDragPayload } from '../media/dragPayload';
import { placeClip } from '../store/timelineCommands';
import type { TimelineCommand, TimelineHost } from '../store/timelineCommands';

/** Snapping distance of a drop, in timeline seconds (the same 150 ms a dragged clip snaps with). */
export const DROP_SNAP = 0.15;

/** The lanes a new timeline starts with: one picture lane and one sound lane, both empty. */
export const NEW_TRACKS: readonly { id: string; kind: TrackKind }[] = [
  { id: 'v1', kind: 'video' },
  { id: 'a1', kind: 'audio' },
];

export function emptyTimeline(): Timeline {
  return {
    version: TL.MODEL_VERSION,
    tracks: NEW_TRACKS.map((t) => ({ id: t.id, kind: t.kind, clips: [] as Clip[] })),
  };
}

/** A timeline with at least one lane. `{tracks: []}` counts as no timeline: there is nothing to edit or drop on. */
export function hasTracks(timeline: Timeline | null | undefined): boolean {
  return !!timeline && Array.isArray(timeline.tracks) && timeline.tracks.length > 0;
}

/** Create the first timeline. A project that already has lanes is left alone (the command becomes a no-op edit). */
export const newTimeline = (): TimelineCommand => ({
  label: 'New timeline',
  recipe: (draft: Draft<TimelineHost>) => {
    const current = draft.job?.timeline as Timeline | null | undefined;
    if (hasTracks(current)) return;
    draft.job.timeline = emptyTimeline();
  },
});

/** Picture goes on a video lane, sound on an audio lane. An image lane takes neither: the bin drag has no image kind yet. */
export function trackAccepts(kind: TrackKind, media: MediaDragPayload['kind']): boolean {
  if (kind === 'video') return media === 'video';
  if (kind === 'audio') return media === 'audio';
  return false;
}

/** A clip id that no clip of this timeline uses yet. */
export function nextClipId(timeline: Timeline): string {
  const used = new Set(timeline.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  let n = 1;
  while (used.has(`clip-${n}`)) n += 1;
  return `clip-${n}`;
}

export type DropRejection = 'NO_TRACK' | 'NO_SOURCE' | 'KIND' | 'TOO_SHORT';

export interface DropPlan {
  trackId: string;
  clip: Clip;
}

export type DropResult =
  | { ok: true; plan: DropPlan; command: TimelineCommand }
  | { ok: false; reason: DropRejection };

const freeAt = (track: Track, start: number, length: number): boolean =>
  track.clips.every((c) => start >= TL.clipEnd(c) - TL.EPS || start + length <= c.start + TL.EPS);

const endOf = (track: Track): number =>
  track.clips.reduce((max, c) => Math.max(max, TL.clipEnd(c)), 0);

/**
 * Where a media item dropped at `at` on `trackId` would land: the drop time snapped to a neighbour edge, or the end of the
 * lane when that spot is taken. Returns the clip it would add, without touching the timeline.
 */
export function planDrop(
  timeline: Timeline,
  trackId: string,
  media: MediaDragPayload,
  at: number,
): DropPlan | { reason: DropRejection } {
  const track = timeline.tracks.find((t) => t.id === trackId);
  if (!track) return { reason: 'NO_TRACK' };
  if (!trackAccepts(track.kind, media.kind)) return { reason: 'KIND' };
  const src = media.source ?? media.proxy;
  if (src === null || src === '') return { reason: 'NO_SOURCE' };
  const length = media.duration;
  if (!Number.isFinite(length) || length < TL.MIN_CLIP) return { reason: 'TOO_SHORT' };
  const wanted = TL.snap(Math.max(0, Number.isFinite(at) ? at : 0), TL.snapTargets(timeline, trackId), DROP_SNAP);
  const start = freeAt(track, wanted, length) ? wanted : endOf(track);
  const clip: Clip = { id: nextClipId(timeline), src, in: 0, out: length, start, speed: 1 };
  return { trackId, clip };
}

/** The undoable command that adds the dropped media, or the reason the drop was refused. */
export function dropMedia(
  timeline: Timeline,
  trackId: string,
  media: MediaDragPayload,
  at: number,
): DropResult {
  const plan = planDrop(timeline, trackId, media, at);
  if ('reason' in plan) return { ok: false, reason: plan.reason };
  return { ok: true, plan, command: placeClip(plan.trackId, plan.clip) };
}
