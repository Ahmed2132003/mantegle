// Which inspector edits the live preview can show and which need an accurate frame from the engine (P44).
// The live preview draws the compositor's canvas (renderFrame) over the proxy video: it has the item animations and, since P42,
// the keyframe evaluator that matches Python exactly - but it draws no colour grade, no xfade blend and no speed/freeze/ramp
// remap of the source frame. So every edit here is either exact in the preview ('ts') or flagged, with render_still as the
// accurate-frame fallback ('engine-still') - the same vocabulary engine-ts/anim.ts uses for animation presets.
import { composedLayout } from '../../engine-ts/timeline';
import type { Timeline } from '../../engine-ts/timeline';

export type InspectorEdit =
  | 'transition'
  | 'speed'
  | 'freeze'
  | 'ramp'
  | 'reverse'
  | 'colour'
  | 'lut'
  | 'keyframes';

export interface PreviewNote {
  /** 'ts' = the live preview shows this edit faithfully; 'engine-still' = it does not, ask the engine for the frame. */
  source: 'ts' | 'engine-still';
  approximated: boolean;
  /** i18n key explaining what the preview does show. */
  noteKey: string;
}

/** One row per inspector edit. The reason strings live in i18n (inspector.preview.*) so both languages read naturally. */
export const PREVIEW_NOTES: Readonly<Record<InspectorEdit, PreviewNote>> = {
  transition: {
    source: 'engine-still',
    approximated: true,
    noteKey: 'inspector.preview.transition',
  },
  speed: { source: 'engine-still', approximated: true, noteKey: 'inspector.preview.speed' },
  freeze: { source: 'engine-still', approximated: true, noteKey: 'inspector.preview.freeze' },
  ramp: { source: 'engine-still', approximated: true, noteKey: 'inspector.preview.ramp' },
  reverse: { source: 'engine-still', approximated: true, noteKey: 'inspector.preview.reverse' },
  colour: { source: 'engine-still', approximated: true, noteKey: 'inspector.preview.colour' },
  lut: { source: 'engine-still', approximated: true, noteKey: 'inspector.preview.lut' },
  // The P42 keyframe evaluator is the same maths Python draws with (keyframes.test.ts replays the shipped parity table),
  // so a keyframed item really is exact in the live preview.
  keyframes: { source: 'ts', approximated: false, noteKey: 'inspector.preview.keyframes' },
};

export const previewNote = (edit: InspectorEdit): PreviewNote => PREVIEW_NOTES[edit];

/** True when the live preview cannot be trusted for this edit, so the panel offers the accurate frame. */
export const needsAccurateFrame = (edit: InspectorEdit): boolean => PREVIEW_NOTES[edit].approximated;

/** The edits a panel of each kind can produce, for the "what the preview shows" summary. */
export const CLIP_EDITS: readonly InspectorEdit[] = ['transition', 'speed', 'freeze', 'ramp', 'reverse', 'colour', 'lut'];
export const ITEM_EDITS: readonly InspectorEdit[] = ['keyframes'];

export interface FrameTarget {
  kind: 'clip' | 'item';
  id: string;
  start: number;
}

/** The timeline second the accurate frame is taken at: the first second the edit affects (a clip's start, an item's start). */
export function accurateFrameTime(target: FrameTarget | null): number {
  if (!target) return 0;
  return Math.max(0, target.start);
}

/** A clip's composed start for an engine still, or null when it is not there. */
export function clipStart(timeline: Timeline | null | undefined, clipId: string): number | null {
  if (!timeline) return null;
  for (const track of timeline.tracks) {
    const row = composedLayout(track).clips.find((item) => item.clip.id === clipId);
    if (row) return row.start;
  }
  return null;
}


/** Midpoint of the effective transition, in composed seconds. No transition when the clips don't touch. */
export function transitionMidpoint(timeline: Timeline | null, clipId: string, side: 'in' | 'out'): number | null {
  for (const track of timeline?.tracks ?? []) {
    const i = track.clips.findIndex((clip) => clip.id === clipId);
    if (i < 0) continue;
    const item = composedLayout(track).clips[i + (side === 'out' ? 1 : 0)];
    return item?.transition ? item.start + item.transition.duration / 2 : null;
  }
  return null;
}
