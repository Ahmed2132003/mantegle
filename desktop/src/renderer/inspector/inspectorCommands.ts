// Inspector commands (P44): the transition picker, the speed controls, the colour panel and the keyframe editor all write the
// cfg through these generators. Each one returns {label, mergeKey?, recipe} for ProjectStore.edit, so every panel action is one
// undo step; the validation lives here (not in the components), so a bad value throws BEFORE the project is written.
//
// Nothing here re-implements engine maths: transitions are validated against engine-ts/timeline's TRANSITIONS and speed against
// its SPEED_MIN / MAX_SPEED, colour against mt.colour's ranges (catalog.ts mirrors them), keyframes against keyframes.ts.
import type { Draft } from 'immer';
import * as TL from '../../engine-ts/timeline';
import type { Timeline } from '../../engine-ts/timeline';
import { TRANSITION_MAX_DURATION, cleanColour, colourToCfg, isLutPath } from './catalog';
import { cleanTracks, toCfgTracks, tracksEmpty } from './keyframes';
import type { KeyTracks } from './keyframes';

/** The part of ProjectData the inspector touches: the engine job. */
export interface InspectorHost {
  job: {
    timeline?: Timeline | null;
    colour?: Record<string, unknown>;
    texts?: Record<string, unknown>[];
    elements?: Record<string, unknown>[];
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

export interface InspectorCommand {
  label: string;
  /** Rapid edits of the same control collapse into one undo step (a slider drag). */
  mergeKey?: string;
  recipe: (draft: Draft<InspectorHost>) => void;
}

export class InspectorError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'InspectorError';
    this.code = code;
  }
}

export const ITEM_KINDS = ['texts', 'elements', 'layers', 'video_layers', 'cards', 't2.cards', 't3.cards', 't4.cards'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** These paths are the renderer's card namespaces. T4 also accepts a single card or a bare array. */
export function itemsFor(job: InspectorHost['job'], kind: ItemKind): readonly unknown[] {
  if (!kind.includes('.')) return Array.isArray(job[kind]) ? (job[kind] as unknown[]) : [];
  const [template] = kind.split('.');
  const cards = record(job[template]).cards;
  if (Array.isArray(cards)) return cards;
  if (kind !== 't4.cards') return [];
  const cfg = record(cards);
  if ('media' in cfg) return [cfg];
  return Array.isArray(cfg.cards) ? cfg.cards : [];
}

export function itemDuration(job: InspectorHost['job'], kind: ItemKind, item: Record<string, unknown>): number {
  const start = Number(item.start ?? 0);
  const end = Number(item.end);
  if (item.end != null && end > start) return end - start;
  if (kind === 'layers') {
    const lastKey = Object.values(cleanTracksSafe(item.keyframes)).reduce((last, tr) =>
      Math.max(last, tr?.points.at(-1)?.t ?? 0), 0);
    return Math.max(10, lastKey, Number(job.duration) || 0);
  }
  if (kind.endsWith('cards')) return Number(item.hold) || (kind === 't4.cards' ? 5 : 4);
  return 0.1;
}

function cleanTracksSafe(raw: unknown): KeyTracks {
  try { return cleanTracks(raw); } catch { return {}; }
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Reads the draft, runs `fn` on a plain copy and writes the result back only if it changed (no empty undo step). */
function editJob(draft: Draft<InspectorHost>, fn: (job: InspectorHost['job']) => void): void {
  if (!draft.job) throw new InspectorError('NO_JOB', 'this project has no job yet');
  const before = JSON.stringify(draft.job);
  const copy = JSON.parse(JSON.stringify(draft.job)) as InspectorHost['job'];
  fn(copy);
  if (JSON.stringify(copy) === before) return;
  draft.job = copy;
}

/** The clip and the track it sits on, or a NOT_FOUND error (the same code the timeline commands use). */
export function findClip(
  job: InspectorHost['job'],
  clipId: string,
): { trackId: string; clip: TL.Clip } {
  const tl = job?.timeline;
  if (!tl) throw new InspectorError('NO_TIMELINE', 'this project has no timeline yet');
  for (const track of tl.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { trackId: track.id, clip };
  }
  throw new InspectorError('NOT_FOUND', `no clip '${clipId}' on this timeline`);
}

export function findItem(
  job: InspectorHost['job'],
  kind: ItemKind,
  index: number,
): Record<string, unknown> {
  const value = itemsFor(job, kind)[index];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InspectorError('NOT_FOUND', `no ${kind}[${index}] in this job`);
  }
  return record(value);
}

const withClip = (
  draft: Draft<InspectorHost>,
  clipId: string,
  fn: (clip: TL.Clip) => void,
): void =>
  editJob(draft, (job) => {
    const { clip } = findClip(job, clipId);
    fn(clip);
  });

/** Only video clips can use vidstab. Removing the setting is always allowed. */
export function setStabilise(clipId: string, enabled: boolean): InspectorCommand {
  return {
    label: enabled ? 'Enable stabilisation' : 'Disable stabilisation',
    recipe: (d) => editJob(d, (job) => {
      const { clip, trackId } = findClip(job, clipId);
      if (enabled && job.timeline?.tracks.find((track) => track.id === trackId)?.kind !== 'video') {
        throw new InspectorError('NOT_VIDEO', 'stabilisation needs a video clip');
      }
      if (enabled) clip.stabilise = true;
      else delete clip.stabilise;
    }),
  };
}

// ---- transitions -----------------------------------------------------------------------------------------------------------

export type TransitionSide = 'in' | 'out';

/** Sets (or clears, with type null / 'none' / a zero duration) the transition on one side of a clip. */
export function setTransition(
  clipId: string,
  side: TransitionSide,
  type: TL.TransitionType | null,
  duration = 0.5,
): InspectorCommand {
  if (type !== null && !(TL.TRANSITIONS as readonly string[]).includes(type)) {
    throw new InspectorError('BAD_TRANSITION', `unknown transition '${String(type)}'`);
  }
  if (!isFiniteNumber(duration) || duration < 0 || duration > TRANSITION_MAX_DURATION) {
    throw new InspectorError('BAD_TRANSITION', `a transition is 0 to ${TRANSITION_MAX_DURATION} s`);
  }
  const clear = type === null || type === 'none' || duration === 0;
  return {
    label: clear ? `Clear ${side} transition on ${clipId}` : `${type} ${side} on ${clipId}`,
    recipe: (d) =>
      withClip(d, clipId, (clip) => {
        const current = clip.transitions ?? {};
        if (clear) {
          const next = { ...current };
          delete next[side];
          if (next.in === undefined && next.out === undefined) delete clip.transitions;
          else clip.transitions = next;
          return;
        }
        clip.transitions = { ...current, [side]: { type: type as TL.TransitionType, duration } };
      }),
  };
}

// ---- speed -----------------------------------------------------------------------------------------------------------------

export interface SpeedPatch {
  speed?: number;
  pitch?: 'preserve' | 'shift';
  reverse?: boolean;
  freeze?: { at: number; duration: number } | null;
  ramp?: Array<{ at: number; speed: number }> | null;
}

const checkSpeed = (v: unknown, what: string): number => {
  if (!isFiniteNumber(v)) throw new InspectorError('BAD_NUMBER', `${what} must be a number`);
  if (v < TL.SPEED_MIN || v > TL.MAX_SPEED) {
    throw new InspectorError('OUT_OF_RANGE', `${what} must be ${TL.SPEED_MIN}x to ${TL.MAX_SPEED}x`);
  }
  return v;
};

/** Writes the speed fields of a clip. A field set to its neutral value (1x, preserve, no reverse, no freeze, no ramp) is
 *  REMOVED, so a plain clip carries no speed keys and renders exactly as before. */
export function setSpeed(clipId: string, patch: SpeedPatch): InspectorCommand {
  if (patch.speed !== undefined) checkSpeed(patch.speed, 'speed');
  if (patch.pitch !== undefined && patch.pitch !== 'preserve' && patch.pitch !== 'shift') {
    throw new InspectorError('BAD_PITCH', "pitch must be 'preserve' or 'shift'");
  }
  if (patch.freeze) {
    const f = patch.freeze;
    if (!isFiniteNumber(f.at) || !isFiniteNumber(f.duration) || f.duration <= 0) {
      throw new InspectorError('BAD_FREEZE', 'a freeze needs a point and a positive duration');
    }
  }
  if (patch.ramp) {
    for (const k of patch.ramp) {
      if (!isFiniteNumber(k.at)) throw new InspectorError('BAD_RAMP', 'a ramp keyframe needs a time');
      checkSpeed(k.speed, 'a ramp speed');
    }
  }
  return {
    label: `Speed of ${clipId}`,
    mergeKey: `speed:${clipId}`,
    recipe: (d) =>
      withClip(d, clipId, (clip) => {
        if (patch.speed !== undefined) {
          if (Math.abs(patch.speed - 1) < 1e-9) delete clip.speed;
          else clip.speed = patch.speed;
        }
        if (patch.pitch !== undefined) {
          if (patch.pitch === 'preserve') delete clip.pitch;
          else clip.pitch = patch.pitch;
        }
        if (patch.reverse !== undefined) {
          if (patch.reverse) clip.reverse = true;
          else delete clip.reverse;
        }
        if (patch.freeze !== undefined) {
          if (patch.freeze === null) {
            delete clip.freeze;
          } else {
            const at = Math.max(clip.in, Math.min(clip.out, patch.freeze.at));
            clip.freeze = { at, duration: patch.freeze.duration };
          }
        }
        if (patch.ramp !== undefined) {
          if (patch.ramp === null || patch.ramp.length === 0) {
            delete clip.ramp;
          } else {
            const sorted = [...patch.ramp].sort((a, b) => a.at - b.at);
            clip.ramp = sorted.map((k) => ({
              at: Math.max(clip.in, Math.min(clip.out, k.at)),
              speed: k.speed,
            }));
          }
        }
      }),
  };
}

// ---- colour ----------------------------------------------------------------------------------------------------------------

/** Where a grade goes: a clip's own grade, or the job-level grade on the finished frame. */
export type ColourTarget = { clipId: string } | 'global';

export function setColour(target: ColourTarget, patch: Record<string, unknown> | null): InspectorCommand {
  // cleanColour throws ColourError (BAD_COLOUR / UNKNOWN_KEY / OUT_OF_RANGE / BAD_PRESET / BAD_LUT) before any write.
  const clean = patch === null ? { values: {} } : cleanColour(patch);
  const cfg = colourToCfg(clean);
  const label = target === 'global' ? 'Global grade' : `Grade of ${target.clipId}`;
  return {
    label,
    mergeKey: target === 'global' ? 'colour:global' : `colour:${target.clipId}`,
    recipe: (d) =>
      editJob(d, (job) => {
        const apply = (holder: Record<string, unknown>): void => {
          if (Object.keys(cfg).length === 0) delete holder['colour'];
          else holder['colour'] = { ...cfg };
        };
        if (target === 'global') {
          apply(job as Record<string, unknown>);
          return;
        }
        const { clip } = findClip(job, target.clipId);
        apply(clip as unknown as Record<string, unknown>);
      }),
  };
}

/** The LUT import: a path to a .cube/.3dl/.dat/.m3d file (or '' to remove it). */
export function setLut(target: ColourTarget, path: string): InspectorCommand {
  if (path !== '' && !isLutPath(path)) {
    throw new InspectorError('BAD_LUT', 'a LUT must be a .cube, .3dl, .dat or .m3d file');
  }
  return {
    label: path === '' ? 'Remove LUT' : 'Set LUT',
    recipe: (d) =>
      editJob(d, (job) => {
        const holder: Record<string, unknown> =
          target === 'global'
            ? (job as Record<string, unknown>)
            : (findClip(job, target.clipId).clip as unknown as Record<string, unknown>);
        const existing = (holder['colour'] ?? {}) as Record<string, unknown>;
        const next = { ...existing };
        if (path === '') delete next['lut'];
        else next['lut'] = path;
        if (Object.keys(next).length === 0) delete holder['colour'];
        else holder['colour'] = next;
      }),
  };
}

// ---- keyframes -------------------------------------------------------------------------------------------------------------

/** Writes an item's keyframe tracks (the LIST form the job holds); an empty set removes the key entirely. */
export function setKeyframes(kind: ItemKind, index: number, tracks: KeyTracks): InspectorCommand {
  const list = toCfgTracks(cleanTracks(toCfgTracks(tracks)));
  const empty = tracksEmpty(cleanTracks(list));
  return {
    label: empty ? 'Clear keyframes' : 'Keyframes',
    mergeKey: `keyframes:${kind}:${index}`,
    recipe: (d) =>
      editJob(d, (job) => {
        const item = findItem(job, kind, index);
        if (empty) delete item['keyframes'];
        else item['keyframes'] = list;
      }),
  };
}

// ---- dispatcher ------------------------------------------------------------------------------------------------------------

export type InspectorSpec =
  | { op: 'transition'; clipId: string; side: TransitionSide; type: TL.TransitionType | null; duration?: number }
  | { op: 'speed'; clipId: string; patch: SpeedPatch }
  | { op: 'colour'; clipId?: string; patch: Record<string, unknown> | null }
  | { op: 'lut'; clipId?: string; path: string }
  | { op: 'keyframes'; kind: ItemKind; index: number; tracks: KeyTracks };

/** One dispatcher for a serialised panel action (an RPC payload or a menu entry). */
export function inspectorCommand(spec: InspectorSpec): InspectorCommand {
  switch (spec.op) {
    case 'transition':
      return setTransition(spec.clipId, spec.side, spec.type, spec.duration ?? 0.5);
    case 'speed':
      return setSpeed(spec.clipId, spec.patch);
    case 'colour':
      return setColour(spec.clipId === undefined ? 'global' : { clipId: spec.clipId }, spec.patch);
    case 'lut':
      return setLut(spec.clipId === undefined ? 'global' : { clipId: spec.clipId }, spec.path);
    case 'keyframes':
      return setKeyframes(spec.kind, spec.index, spec.tracks);
    default:
      throw new InspectorError('BAD_OP', `unknown inspector operation '${String((spec as { op: string }).op)}'`);
  }
}

