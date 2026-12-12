// TypeScript port of the timeline operations in mt/timeline.py (P37-P40 + the P43A additions snap / ripple_delete).
// Python is the reference: tools/mt_export_timeline_vectors.py exports operation sequences with their expected results and
// timeline.test.ts replays every one of them here. Keep the order of operations and the error codes identical; never round.
//
// A clip covers (out - in) / speed timeline seconds from `start`; a freeze covers freeze.duration and a ramp covers the sum of
// its keyframe spans (see clipPieces), exactly like the Python model.

export const MODEL_VERSION = 1;
export const MAX_TRACKS = 8;
export const MIN_CLIP = 0.04;
export const SPEED_MIN = 0.25;
export const MAX_SPEED = 4.0;
export const EPS = 1e-6;
export const TRACK_KINDS = ['video', 'audio', 'image'] as const;
export const TRANSITIONS = [
  'none',
  'fade',
  'fadeblack',
  'dissolve',
  'wipeleft',
  'wiperight',
  'wipeup',
  'wipedown',
  'slideleft',
  'slideright',
  'circleopen',
  'zoomin',
] as const;

export type TrackKind = (typeof TRACK_KINDS)[number];
export type TransitionType = (typeof TRANSITIONS)[number];

export interface Transition {
  type: TransitionType;
  duration: number;
}

export interface Clip {
  id: string;
  src: string;
  in: number;
  out: number;
  start: number;
  speed?: number;
  pitch?: 'preserve' | 'shift';
  reverse?: boolean;
  freeze?: { at: number; duration: number };
  ramp?: { at: number; speed: number }[];
  colour?: Record<string, unknown>;
  stabilise?: boolean;
  transitions?: { in?: Transition; out?: Transition };
}

export interface Track {
  id: string;
  kind: TrackKind;
  clips: Clip[];
  muted?: boolean;
}

export interface Timeline {
  version: number;
  tracks: Track[];
}

/** A stable, machine-readable failure - the same codes mt.timeline raises. */
export class TimelineError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'TimelineError';
    this.code = code;
  }
}

export interface Piece {
  in: number;
  out: number;
  speed: number;
  length: number;
  freeze: boolean;
  reverse: boolean;
}

const num = (v: unknown, name: string, lo?: number, hi?: number): number => {
  if (typeof v === 'boolean' || typeof v !== 'number' || !Number.isFinite(v)) {
    throw new TimelineError('BAD_NUMBER', `${name} must be a finite number`);
  }
  if (lo !== undefined && v < lo) throw new TimelineError('OUT_OF_RANGE', `${name} must be >= ${lo}`);
  if (hi !== undefined && v > hi) throw new TimelineError('OUT_OF_RANGE', `${name} must be <= ${hi}`);
  return v;
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The sub-clips a clip plays as (mirror of mt.timeline.clip_pieces). */
export function clipPieces(clip: Clip): Piece[] {
  const a = clip.in;
  const b = clip.out;
  const speed = clip.speed ?? 1;
  if (clip.freeze) {
    return [
      {
        in: clip.freeze.at,
        out: clip.freeze.at + MIN_CLIP,
        speed: 1,
        length: clip.freeze.duration,
        freeze: true,
        reverse: false,
      },
    ];
  }
  if (clip.ramp && clip.ramp.length > 0) {
    const keys = [...clip.ramp].sort((x, y) => x.at - y.at);
    const out: Piece[] = [];
    let cur = a;
    keys.forEach((k, i) => {
      const next = i + 1 < keys.length ? keys[i + 1].at : b;
      if (next - cur <= EPS) return;
      out.push({
        in: cur,
        out: next,
        speed: k.speed,
        length: (next - cur) / k.speed,
        freeze: false,
        reverse: Boolean(clip.reverse),
      });
      cur = next;
    });
    if (cur < b - EPS) {
      const sp = keys[keys.length - 1].speed;
      out.push({ in: cur, out: b, speed: sp, length: (b - cur) / sp, freeze: false, reverse: Boolean(clip.reverse) });
    }
    return out;
  }
  return [{ in: a, out: b, speed, length: (b - a) / speed, freeze: false, reverse: Boolean(clip.reverse) }];
}

export const clipLength = (clip: Clip): number =>
  clipPieces(clip).reduce((sum, p) => sum + p.length, 0);

export const clipEnd = (clip: Clip): number => clip.start + clipLength(clip);

/** Mirror of mt.timeline.normalise: a clean copy with clips sorted by start, or a TimelineError. */
export function normalise(raw: Timeline): Timeline {
  if (!raw || typeof raw !== 'object') throw new TimelineError('BAD_TIMELINE', 'the timeline must be an object');
  const version = raw.version ?? MODEL_VERSION;
  if (version !== MODEL_VERSION) throw new TimelineError('BAD_VERSION', `unsupported timeline version ${version}`);
  if (!Array.isArray(raw.tracks)) throw new TimelineError('BAD_TRACKS', 'tracks must be a list');
  if (raw.tracks.length > MAX_TRACKS) {
    throw new TimelineError('TOO_MANY_TRACKS', `a timeline may hold at most ${MAX_TRACKS} tracks, got ${raw.tracks.length}`);
  }
  const seenIds = new Set<string>();
  const seenTracks = new Set<string>();
  const tracks = raw.tracks.map((t) => {
    if (!t || typeof t !== 'object') throw new TimelineError('BAD_TRACK', 'a track must be an object');
    if (typeof t.id !== 'string' || t.id === '') throw new TimelineError('BAD_ID', 'a track needs a non-empty string id');
    if (seenTracks.has(t.id)) throw new TimelineError('DUPLICATE_ID', `track id '${t.id}' is used twice`);
    seenTracks.add(t.id);
    if (!(TRACK_KINDS as readonly string[]).includes(t.kind)) {
      throw new TimelineError('BAD_KIND', `track '${t.id}' has an unknown kind '${t.kind}'`);
    }
    if (!Array.isArray(t.clips ?? [])) throw new TimelineError('BAD_CLIPS', `track '${t.id}' clips must be a list`);
    const clips = (t.clips ?? []).map((c) => cleanClip(c, seenIds)).sort((x, y) => x.start - y.start || (x.id < y.id ? -1 : 1));
    for (let i = 1; i < clips.length; i += 1) {
      if (clips[i].start < clipEnd(clips[i - 1]) - EPS) {
        throw new TimelineError('OVERLAP', `track '${t.id}': clips '${clips[i - 1].id}' and '${clips[i].id}' overlap`);
      }
    }
    if ('muted' in t && typeof t.muted !== 'boolean') {
      throw new TimelineError('BAD_MUTE', `track '${t.id}' muted must be a boolean`);
    }
    return { id: t.id, kind: t.kind, clips, ...(t.muted ? { muted: true } : {}) };
  });
  return { version: MODEL_VERSION, tracks };
}

function cleanClip(raw: Clip, seen: Set<string>): Clip {
  if (!raw || typeof raw !== 'object') throw new TimelineError('BAD_CLIP', 'a clip must be an object');
  if (typeof raw.id !== 'string' || raw.id === '') throw new TimelineError('BAD_ID', 'a clip needs a non-empty string id');
  if (seen.has(raw.id)) throw new TimelineError('DUPLICATE_ID', `clip id '${raw.id}' is used twice`);
  seen.add(raw.id);
  if (typeof raw.src !== 'string' || raw.src === '') throw new TimelineError('BAD_SRC', `clip '${raw.id}' needs a src`);
  const a = num(raw.in, `clip '${raw.id}' in`, 0);
  const b = num(raw.out, `clip '${raw.id}' out`);
  if (b <= a) throw new TimelineError('REVERSED', `clip '${raw.id}' has out <= in`);
  if (b - a < MIN_CLIP - EPS) throw new TimelineError('TOO_SHORT', `clip '${raw.id}' is shorter than ${MIN_CLIP}s of source`);
  const speed = num(raw.speed ?? 1, `clip '${raw.id}' speed`, SPEED_MIN, MAX_SPEED);
  const start = num(raw.start ?? 0, `clip '${raw.id}' start`, 0);
  const out: Clip = { id: raw.id, src: raw.src, in: a, out: b, start, speed };
  if (raw.pitch !== undefined) out.pitch = raw.pitch;
  if (raw.reverse) out.reverse = true;
  if (raw.freeze !== undefined) out.freeze = { at: raw.freeze.at, duration: raw.freeze.duration };
  if (raw.ramp !== undefined) out.ramp = raw.ramp.map((k) => ({ at: k.at, speed: k.speed }));
  if (raw.colour !== undefined) out.colour = clone(raw.colour);
  if (raw.stabilise) out.stabilise = true;
  if (raw.transitions !== undefined) out.transitions = clone(raw.transitions);
  return out;
}

export function findTrack(timeline: Timeline, trackId: string): Track {
  const t = timeline.tracks.find((x) => x.id === trackId);
  if (!t) throw new TimelineError('NOT_FOUND', `no track with id '${trackId}'`);
  return t;
}

export function findClip(timeline: Timeline, clipId: string): { track: Track; clip: Clip } {
  for (const track of timeline.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  throw new TimelineError('NOT_FOUND', `no clip with id '${clipId}'`);
}

export const duration = (timeline: Timeline): number =>
  timeline.tracks.reduce((max, t) => t.clips.reduce((m, c) => Math.max(m, clipEnd(c)), max), 0);

/** A transition joins clips i-1 and i (they must touch); its duration is clamped to both clips. */
export function transitionBefore(track: Track, index: number): Transition | null {
  if (index <= 0 || index >= track.clips.length) return null;
  const a = track.clips[index - 1];
  const b = track.clips[index];
  if (Math.abs(b.start - clipEnd(a)) > 1e-6) return null;
  const spec = a.transitions?.out ?? b.transitions?.in;
  if (!spec || spec.type === 'none') return null;
  const d = Math.min(spec.duration, clipLength(a), clipLength(b));
  if (d <= EPS) return null;
  return { type: spec.type, duration: d };
}

export interface LayoutItem {
  clip: Clip;
  start: number;
  length: number;
  transition: Transition | null;
}

/** Where a track's clips land once its transitions overlap them (mirror of composed_layout). */
export function composedLayout(track: Track): { clips: LayoutItem[]; duration: number } {
  const clips: LayoutItem[] = [];
  let pos = 0;
  let shift = 0;
  track.clips.forEach((clip, i) => {
    const tr = transitionBefore(track, i);
    let start = clip.start - shift;
    const length = clipLength(clip);
    if (tr) {
      start -= tr.duration;
      shift += tr.duration;
    }
    clips.push({ clip, start: Math.max(0, start), length, transition: tr });
    pos = start + length;
  });
  return { clips, duration: Math.max(0, pos) };
}

export const composedDuration = (timeline: Timeline): number =>
  timeline.tracks.reduce((max, t) => Math.max(max, composedLayout(t).duration), 0);

// ---- operations ------------------------------------------------------------------------------------------------------------
function withClips(timeline: Timeline, trackId: string, clips: Clip[]): Timeline {
  const out = clone(timeline);
  findTrack(out, trackId).clips = clips;
  return normalise(out);
}

export function place(timeline: Timeline, trackId: string, clip: Clip): Timeline {
  const track = findTrack(timeline, trackId);
  return withClips(timeline, trackId, [...track.clips, clone(clip)]);
}

export function trim(timeline: Timeline, clipId: string, side: 'in' | 'out', delta: number): Timeline {
  if (side !== 'in' && side !== 'out') throw new TimelineError('BAD_SIDE', "side must be 'in' or 'out'");
  const { track, clip } = findClip(timeline, clipId);
  const d = num(delta, 'delta');
  const speed = clip.speed ?? 1;
  const next: Clip = clone(clip);
  if (side === 'in') {
    next.in = clip.in + d;
    next.start = clip.start + d / speed;
  } else {
    next.out = clip.out - d;
  }
  if (next.out - next.in < MIN_CLIP - EPS) {
    throw new TimelineError('TOO_SHORT', `trimming '${clipId}' would leave less than ${MIN_CLIP}s`);
  }
  if (next.start < -EPS) throw new TimelineError('OUT_OF_RANGE', `trimming '${clipId}' would start before zero`);
  return withClips(timeline, track.id, track.clips.map((c) => (c.id === clipId ? next : c)));
}

export function split(timeline: Timeline, clipId: string, at: number): Timeline {
  const { track, clip } = findClip(timeline, clipId);
  const t = num(at, 'at');
  const speed = clip.speed ?? 1;
  const start = clip.start;
  const end = clipEnd(clip);
  if (!(start + MIN_CLIP / speed - EPS <= t && t <= end - MIN_CLIP / speed + EPS)) {
    throw new TimelineError('OUT_OF_RANGE', `split point ${t} is not inside clip '${clipId}'`);
  }
  const cut = clip.in + (t - start) * speed;
  const left: Clip = { ...clone(clip), out: cut };
  const ids = new Set(timeline.tracks.flatMap((tr) => tr.clips.map((c) => c.id)));
  let n = 2;
  let rightId = `${clipId}.2`;
  while (ids.has(rightId)) {
    n += 1;
    rightId = `${clipId}.${n}`;
  }
  const right: Clip = { ...clone(clip), id: rightId, in: cut, start: t };
  const clips: Clip[] = [];
  for (const c of track.clips) {
    if (c.id === clipId) clips.push(left, right);
    else clips.push(c);
  }
  return withClips(timeline, track.id, clips);
}

export function move(timeline: Timeline, clipId: string, start: number, trackId?: string | null): Timeline {
  const { track, clip } = findClip(timeline, clipId);
  const s = num(start, 'start', 0);
  const targetId = trackId ?? track.id;
  const target = findTrack(timeline, targetId);
  if (target.id !== track.id && target.kind !== track.kind) {
    throw new TimelineError('KIND_MISMATCH', `cannot move a ${track.kind} clip to a ${target.kind} track`);
  }
  const moved: Clip = { ...clone(clip), start: s };
  if (target.id === track.id) {
    return withClips(timeline, track.id, track.clips.map((c) => (c.id === clipId ? moved : c)));
  }
  const src = track.clips.filter((c) => c.id !== clipId);
  const dst = [...target.clips, moved];
  const out = withClips(timeline, track.id, src);
  return withClips(out, target.id, dst);
}

export function ripple(timeline: Timeline, clipId: string, delta: number): Timeline {
  const { track, clip } = findClip(timeline, clipId);
  const d = num(delta, 'delta');
  const end = clipEnd(clip);
  const clips = track.clips.map((c) => {
    if (c.start >= end - EPS && c.id !== clipId) {
      const moved = { ...clone(c), start: c.start + d };
      if (moved.start < -EPS) throw new TimelineError('OUT_OF_RANGE', `ripple would push '${c.id}' before zero`);
      return moved;
    }
    return clone(c);
  });
  return withClips(timeline, track.id, clips);
}

/** P43A: remove a clip and close the gap on its track. */
export function rippleDelete(timeline: Timeline, clipId: string): Timeline {
  const { track, clip } = findClip(timeline, clipId);
  const length = clipLength(clip);
  const end = clipEnd(clip);
  const clips: Clip[] = [];
  for (const c of track.clips) {
    if (c.id === clipId) continue;
    if (c.start >= end - EPS) clips.push({ ...clone(c), start: Math.max(0, c.start - length) });
    else clips.push(clone(c));
  }
  return withClips(timeline, track.id, clips);
}

export function resolveOverlaps(timeline: Timeline, strategy: 'push' | 'trim' | 'drop' = 'push'): Timeline {
  if (strategy !== 'push' && strategy !== 'trim' && strategy !== 'drop') {
    throw new TimelineError('BAD_STRATEGY', 'strategy must be push, trim or drop');
  }
  const out = clone(timeline);
  for (const track of out.tracks) {
    const sorted = [...(track.clips ?? [])].sort((x, y) => x.start - y.start || (x.id < y.id ? -1 : 1));
    const kept: Clip[] = [];
    for (const c of sorted) {
      if (kept.length === 0) {
        kept.push(c);
        continue;
      }
      const prev = kept[kept.length - 1];
      if (c.start >= clipEnd(prev) - EPS) {
        kept.push(c);
        continue;
      }
      if (strategy === 'push') {
        kept.push({ ...c, start: clipEnd(prev) });
      } else if (strategy === 'trim') {
        const speed = prev.speed ?? 1;
        const room = (c.start - prev.start) * speed;
        if (prev.in + room >= prev.in + MIN_CLIP - EPS) {
          prev.out = prev.in + room;
          kept.push(c);
        } else {
          kept.push({ ...c, start: clipEnd(prev) });
        }
      }
      // 'drop': the later clip disappears
    }
    track.clips = kept;
  }
  return normalise(out);
}

// ---- snapping (P43A) --------------------------------------------------------------------------------------------------------
export function snapTargets(timeline: Timeline, trackId?: string | null): number[] {
  const tracks = timeline.tracks.filter((t) => trackId == null || t.id === trackId);
  const out = new Set<number>([0, Math.round(composedDuration(timeline) * 1e6) / 1e6]);
  for (const t of tracks) {
    for (const c of t.clips) {
      out.add(Math.round(c.start * 1e6) / 1e6);
      out.add(Math.round(clipEnd(c) * 1e6) / 1e6);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export function snap(t: number, targets: number[], threshold = 0.15): number {
  if (threshold <= 0 || targets.length === 0) return t;
  let best = t;
  let bestD = threshold + 1e-9;
  for (const cand of targets) {
    const d = Math.abs(cand - t);
    if (d < bestD - 1e-12 || (Math.abs(d - bestD) <= 1e-12 && cand < best)) {
      best = cand;
      bestD = d;
    }
  }
  return best;
}

export function snapMove(
  timeline: Timeline,
  clipId: string,
  start: number,
  threshold = 0.15,
  trackId?: string | null,
): Timeline {
  const { track, clip } = findClip(timeline, clipId);
  const targets = snapTargets(timeline, track.id).filter(
    (x) => Math.abs(x - clip.start) > 1e-9 && Math.abs(x - clipEnd(clip)) > 1e-9,
  );
  return move(timeline, clipId, snap(start, targets, threshold), trackId);
}
