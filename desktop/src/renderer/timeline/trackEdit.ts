// Multi-track timeline interaction logic (P43B): pure functions that turn a pointer position into one of the P43A timeline
// commands. Nothing here touches the DOM, React or the store, so every rule below is testable directly.
//
// Coordinates: `x` is relative to the visible left edge of the lane viewport (the same convention as timelineGeometry.ts),
// `y` is relative to the top of the lane stack. Time is seconds.
import * as TL from '../../engine-ts/timeline';
import type { Clip, Timeline, Track } from '../../engine-ts/timeline';
import { clampZoom, pixelToTime, timeToPixel } from './timelineGeometry';
import type { TimeView } from './timelineGeometry';
import { SNAP_PX, findSnap } from './timelineSnapping';
import type { SnapTarget } from './timelineSnapping';
import { moveClip, rippleDeleteClip, splitClip, trimClip } from '../store/timelineCommands';
import type { TimelineCommand } from '../store/timelineCommands';

export const LANE_HEIGHT = 64;
export const RULER_HEIGHT = 24;
/** Width of the grab zone at each end of a clip. */
export const TRIM_HANDLE_PX = 10;

export interface TrackFlags {
  muted: boolean;
  locked: boolean;
}
export type TrackFlagMap = Record<string, TrackFlags>;

export interface Marker {
  id: string;
  at: number;
  label?: string;
}

export type DragMode = 'move' | 'start' | 'end';

export interface LaneHit {
  track: Track;
  clip: Clip | null;
  /** Where the pointer landed inside the clip: a trim handle or the body. */
  zone: DragMode | null;
}

/** The lane a y position falls in (null above the first lane or below the last). */
export function laneAt(timeline: Timeline, y: number, laneHeight = LANE_HEIGHT): Track | null {
  const i = Math.floor((y - RULER_HEIGHT) / laneHeight);
  if (i < 0 || i >= timeline.tracks.length) return null;
  return timeline.tracks[i];
}

/** Which clip (if any) sits under a point, and whether the point is on a trim handle. */
export function hitTest(
  timeline: Timeline,
  x: number,
  y: number,
  view: TimeView,
  laneHeight = LANE_HEIGHT,
): LaneHit | null {
  const track = laneAt(timeline, y, laneHeight);
  if (!track) return null;
  const t = pixelToTime(x, view);
  const clip = track.clips.find((c) => t >= c.start && t < TL.clipEnd(c)) ?? null;
  if (!clip) return { track, clip: null, zone: null };
  const left = timeToPixel(clip.start, view);
  const right = timeToPixel(TL.clipEnd(clip), view);
  const handle = Math.min(TRIM_HANDLE_PX, Math.max(2, (right - left) / 3));
  let zone: DragMode = 'move';
  if (x - left <= handle) zone = 'start';
  else if (right - x <= handle) zone = 'end';
  return { track, clip, zone };
}

/** Every time a drag can snap to: the playhead, the markers, and every other clip's edges (P43A snapTargets). */
export function snapTargetsFor(
  timeline: Timeline,
  playhead: number,
  markers: readonly Marker[],
  excludeClipIds: readonly string[] = [],
): SnapTarget[] {
  const exclude = new Set(excludeClipIds);
  const out: SnapTarget[] = [{ time: playhead, kind: 'playhead' }];
  for (const m of markers) out.push({ time: m.at, kind: 'cue' });
  for (const t of TL.snapTargets(timeline)) {
    const taken = timeline.tracks.some((tr) =>
      tr.clips.some((c) => exclude.has(c.id) && (Math.abs(c.start - t) < 1e-9 || Math.abs(TL.clipEnd(c) - t) < 1e-9)),
    );
    if (!taken) out.push({ time: t, kind: 'cue' });
  }
  return out;
}

export interface GestureOptions {
  view: TimeView;
  playhead: number;
  markers: readonly Marker[];
  flags: TrackFlagMap;
  snap?: boolean;
  destinationTrackId?: string;
  /** A locked track refuses every edit; a muted track still edits (mute is a render flag, not an edit lock). */
}

export const isEditable = (flags: TrackFlagMap, trackId: string): boolean => !flags[trackId]?.locked;

const snapThreshold = (view: TimeView): number => SNAP_PX / view.pxPerSec;

/** The command a drag produces, or null when the track is locked / nothing would change. */
export function dragCommand(
  timeline: Timeline,
  clipId: string,
  mode: DragMode,
  dxPx: number,
  o: GestureOptions,
): TimelineCommand | null {
  const { track, clip } = TL.findClip(timeline, clipId);
  if (!isEditable(o.flags, track.id)) return null;
  const delta = dxPx / o.view.pxPerSec;
  const targets = snapTargetsFor(timeline, o.playhead, o.markers, [clipId]);
  const threshold = o.snap === false ? 0 : snapThreshold(o.view);
  if (mode === 'move') {
    const destination = o.destinationTrackId === undefined ? track : TL.findTrack(timeline, o.destinationTrackId);
    if (destination.kind !== track.kind || !isEditable(o.flags, destination.id)) return null;
    const start = Math.max(0, clip.start + delta);
    const hit = findSnap(start, targets, threshold);
    const start2 = hit ? hit.time : start;
    const hitEnd = findSnap(start2 + TL.clipLength(clip), targets, threshold);
    const finalStart = hitEnd && !hit ? hitEnd.time - TL.clipLength(clip) : start2;
    const rounded = Math.round(Math.max(0, finalStart) * 1e6) / 1e6;
    if (destination.id === track.id && Math.abs(rounded - clip.start) < 1e-9) return null;
    return moveClip(clipId, rounded, destination.id);
  }
  const side: 'in' | 'out' = mode === 'start' ? 'in' : 'out';
  const edge = mode === 'start' ? clip.start + delta : TL.clipEnd(clip) + delta;
  const hit = findSnap(edge, targets, threshold);
  const wanted = hit ? hit.time : edge;
  const trimDelta = mode === 'start' ? wanted - clip.start : TL.clipEnd(clip) - wanted;
  if (Math.abs(trimDelta) < 1e-9) return null;
  return trimClip(clipId, side, Math.round(trimDelta * 1e6) / 1e6);
}

/** Split every selected clip at the playhead (the ones the playhead actually crosses). */
export function splitAtPlayheadCommands(
  timeline: Timeline,
  selected: readonly string[],
  playhead: number,
  flags: TrackFlagMap,
): TimelineCommand[] {
  const out: TimelineCommand[] = [];
  let cur = timeline;
  for (const id of selected) {
    let found: { track: Track; clip: Clip };
    try {
      found = TL.findClip(cur, id);
    } catch {
      continue;
    }
    if (!isEditable(flags, found.track.id)) continue;
    const start = found.clip.start;
    const end = TL.clipEnd(found.clip);
    if (!(playhead > start + 1e-6 && playhead < end - 1e-6)) continue;
    const cmd = splitClip(id, playhead);
    try {
      cur = applyCommand(cur, cmd);
      out.push(cmd);
    } catch {
      // The playhead may hit an edge closer than the engine's minimum clip duration.
      continue;
    }
  }
  return out;
}

/** Applies a command to a plain timeline (used to chain several commands before the store sees them). */
export function applyCommand(timeline: Timeline, cmd: TimelineCommand): Timeline {
  const host = { job: { timeline: JSON.parse(JSON.stringify(timeline)) as Timeline } };
  cmd.recipe(host as never);
  return host.job.timeline;
}

/** Ripple delete for a whole selection, in timeline order, so the gaps close correctly one after another. */
export function rippleDeleteCommands(
  timeline: Timeline,
  selected: readonly string[],
  flags: TrackFlagMap,
): TimelineCommand[] {
  const ordered = selected
    .map((id) => {
      try {
        return TL.findClip(timeline, id);
      } catch {
        return null;
      }
    })
    .filter((x): x is { track: Track; clip: Clip } => x !== null)
    .filter((x) => isEditable(flags, x.track.id))
    .sort((a, b) => b.clip.start - a.clip.start); // last first: the earlier starts stay valid
  return ordered.map((x) => rippleDeleteClip(x.clip.id));
}

// ---- selection --------------------------------------------------------------------------------------------------------------
export interface Selection {
  ids: string[];
}

export const isSelected = (sel: Selection, id: string): boolean => sel.ids.includes(id);

export function toggleSelection(sel: Selection, id: string, additive: boolean): Selection {
  if (!additive) return { ids: isSelected(sel, id) ? [] : [id] };
  return isSelected(sel, id) ? { ids: sel.ids.filter((x) => x !== id) } : { ids: [...sel.ids, id] };
}

export function selectRange(timeline: Timeline, a: string, b: string): Selection {
  const all = timeline.tracks.flatMap((t) => t.clips.map((c) => c.id));
  const ia = all.indexOf(a);
  const ib = all.indexOf(b);
  if (ia < 0 || ib < 0) return { ids: [] };
  const [lo, hi] = ia <= ib ? [ia, ib] : [ib, ia];
  return { ids: all.slice(lo, hi + 1) };
}

// ---- view -------------------------------------------------------------------------------------------------------------------
export function zoomToFit(duration: number, width: number): TimeView {
  if (!(duration > 0) || !(width > 0)) return { pxPerSec: clampZoom(60), scrollLeft: 0 };
  return { pxPerSec: clampZoom(width / duration), scrollLeft: 0 };
}

export function zoomBy(view: TimeView, factor: number, anchorX: number): TimeView {
  const pps = clampZoom(view.pxPerSec * factor);
  const anchor = pixelToTime(anchorX, view);
  return { pxPerSec: pps, scrollLeft: Math.max(0, anchor * pps - anchorX) };
}

// ---- markers and flags ------------------------------------------------------------------------------------------------------
export const addMarker = (markers: readonly Marker[], at: number, label?: string): Marker[] => {
  const id = `m${markers.length + 1}`;
  return [...markers, { id, at: Math.max(0, Math.round(at * 1e6) / 1e6), label }].sort((a, b) => a.at - b.at);
};

export const removeMarker = (markers: readonly Marker[], id: string): Marker[] =>
  markers.filter((m) => m.id !== id);

export const toggleFlag = (flags: TrackFlagMap, trackId: string, key: keyof TrackFlags): TrackFlagMap => {
  const cur = flags[trackId] ?? { muted: false, locked: false };
  return { ...flags, [trackId]: { ...cur, [key]: !cur[key] } };
};

/** Track ids that may be edited (everything that is not locked). */
export const editableTracks = (timeline: Timeline, flags: TrackFlagMap): string[] =>
  timeline.tracks.filter((t) => isEditable(flags, t.id)).map((t) => t.id);
