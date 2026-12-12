// Keyframe model for the inspector (P44): the TS mirror of mt/keyframes.py (P42) plus the editing operations the curve view
// needs. Pure - no React, no store, no ffmpeg. The evaluator is the same maths Python draws with, and keyframes.test.ts
// replays the shipped parity table (manifests/keyframes.json) through it, so the curve the editor shows is the curve the
// renderer produces.
//
// A track is {prop, points: [{t, v, ease}]} in ITEM-LOCAL seconds: 0 is the item's start, so moving the item carries its
// keyframes with it. Points are sorted by t; the first value is held before the first point and the last after the last, and
// a point's ease governs the segment that STARTS there (the last point's ease is unused).

export const PROPS = ['x', 'y', 'scale', 'rotation', 'opacity'] as const;
export const EASES = ['linear', 'ease-in', 'ease-out', 'cubic', 'back'] as const;

export type KeyProp = (typeof PROPS)[number];
export type KeyEase = (typeof EASES)[number];

export interface KeyPoint {
  t: number;
  v: number;
  ease: KeyEase;
}
export interface KeyTrack {
  prop: KeyProp;
  points: KeyPoint[];
}
/** {prop: track} - the form the editor edits in; the job stores it as a list. */
export type KeyTracks = Partial<Record<KeyProp, KeyTrack>>;

export const DEFAULT_STATE: Readonly<Record<KeyProp, number>> = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
};

/** How far a value can go, for the curve view's vertical scale and the numeric inputs. */
export const PROP_RANGES: Readonly<Record<KeyProp, readonly [number, number]>> = {
  x: [-2000, 2000],
  y: [-2000, 2000],
  scale: [0.01, 4],
  rotation: [-360, 360],
  opacity: [0, 1],
};

const BACK_C1 = 1.70158;
const BACK_C3 = BACK_C1 + 1.0;

export class KeyframeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'KeyframeError';
    this.code = code;
  }
}

const clamp01 = (u: number): number => (u < 0 ? 0 : u > 1 ? 1 : u);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The easing curve, u clamped to [0,1] first (a track never extrapolates). */
export function ease(u: number, name: KeyEase = 'linear'): number {
  const x = clamp01(u);
  switch (name) {
    case 'linear':
      return x;
    case 'ease-in':
      return x * x;
    case 'ease-out':
      return 1 - (1 - x) * (1 - x);
    case 'cubic':
      return x < 0.5 ? 4 * x * x * x : 1 - 4 * (1 - x) ** 3;
    case 'back':
      return 1 + BACK_C3 * (x - 1) ** 3 + BACK_C1 * (x - 1) ** 2;
    default:
      throw new KeyframeError('BAD_EASE', `unknown easing '${String(name)}'`);
  }
}

const isProp = (v: unknown): v is KeyProp => (PROPS as readonly unknown[]).includes(v);
const isEase = (v: unknown): v is KeyEase => (EASES as readonly unknown[]).includes(v);

/** One validated track: points sorted by t, the same error codes mt.keyframes raises. */
export function cleanTrack(raw: unknown, fallbackProp?: KeyProp): KeyTrack {
  if (typeof raw !== 'object' || raw === null) {
    throw new KeyframeError('BAD_TRACK', 'a track must be an object {prop, points}');
  }
  const r = raw as Record<string, unknown>;
  const prop = r['prop'] ?? fallbackProp;
  if (!isProp(prop)) throw new KeyframeError('BAD_PROP', `unknown keyframe property '${String(prop)}'`);
  const pts = r['points'];
  if (!Array.isArray(pts) || pts.length === 0) {
    throw new KeyframeError('EMPTY_TRACK', `track '${prop}' needs at least one point`);
  }
  const out: KeyPoint[] = [];
  for (const p of pts) {
    if (typeof p !== 'object' || p === null) {
      throw new KeyframeError('BAD_POINT', 'a point must be an object {t, v, ease}');
    }
    const q = p as Record<string, unknown>;
    if (!isFiniteNumber(q['t']) || !isFiniteNumber(q['v'])) {
      throw new KeyframeError('BAD_VALUE', `point t and v of '${prop}' must be finite numbers`);
    }
    const e = q['ease'] ?? 'linear';
    if (!isEase(e)) throw new KeyframeError('BAD_EASE', `unknown easing '${String(e)}'`);
    out.push({ t: q['t'], v: q['v'], ease: e });
  }
  out.sort((a, b) => a.t - b.t);
  if (out.length > 1 && out[0].t < -1e-9) {
    throw new KeyframeError('BAD_VALUE', `track '${prop}' starts before 0`);
  }
  return { prop, points: out };
}

/** A list of tracks or a {prop: track} mapping (a mapping may omit "prop"). Duplicate props keep the LAST one. */
export function cleanTracks(raw: unknown): KeyTracks {
  const out: KeyTracks = {};
  if (raw === null || raw === undefined) return out;
  const items: Array<{ track: unknown; prop?: KeyProp }> = [];
  if (Array.isArray(raw)) {
    for (const t of raw) items.push({ track: t });
  } else if (typeof raw === 'object') {
    for (const [prop, tr] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof tr === 'object' && tr !== null && !Array.isArray(tr)) {
        items.push({ track: tr, prop: isProp(prop) ? prop : undefined });
      } else {
        items.push({ track: { prop, points: tr }, prop: isProp(prop) ? prop : undefined });
      }
    }
  } else {
    throw new KeyframeError('BAD_TRACK', 'keyframes must be a list of tracks or an object of tracks');
  }
  for (const it of items) {
    const tr = cleanTrack(it.track, it.prop);
    out[tr.prop] = tr;
  }
  return out;
}

/** The track's value at local second t: held before the first point and after the last, eased in between. */
export function evalTrack(track: KeyTrack | readonly KeyPoint[], t: number): number {
  const pts: readonly KeyPoint[] = Array.isArray(track) ? (track as readonly KeyPoint[]) : (track as KeyTrack).points;
  if (pts.length === 0) throw new KeyframeError('EMPTY_TRACK', 'cannot evaluate an empty track');
  if (t <= pts[0].t) return pts[0].v;
  if (t >= pts[pts.length - 1].t) return pts[pts.length - 1].v;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a.t <= t && t <= b.t) {
      const span = b.t - a.t;
      if (span <= 1e-12) return b.v;
      const u = ease((t - a.t) / span, a.ease);
      return a.v + (b.v - a.v) * u;
    }
  }
  return pts[pts.length - 1].v;
}

export function evalTracks(tracks: KeyTracks, t: number): Partial<Record<KeyProp, number>> {
  const out: Partial<Record<KeyProp, number>> = {};
  for (const [prop, tr] of Object.entries(tracks) as Array<[KeyProp, KeyTrack]>) {
    out[prop] = evalTrack(tr, t);
  }
  return out;
}

/** P42's state_with_tracks: the item's draw state with the tracks applied (scale and opacity clamped as Python does). */
export interface DrawState {
  alpha: number;
  dx: number;
  dy: number;
  scale: number;
  rotation: number;
}

export function stateWithTracks(
  st: DrawState,
  tracks: KeyTracks,
  localT: number,
): DrawState {
  const vals = evalTracks(tracks, localT);
  return {
    alpha: vals.opacity === undefined ? st.alpha : st.alpha * Math.max(0, Math.min(1, vals.opacity)),
    dx: vals.x ?? st.dx,
    dy: vals.y ?? st.dy,
    scale: vals.scale === undefined ? st.scale : Math.max(0.01, vals.scale),
    rotation: vals.rotation ?? st.rotation,
  };
}

const sortPoints = (points: KeyPoint[]): KeyPoint[] => [...points].sort((a, b) => a.t - b.t);

/** Adds a point, or replaces the value of a point at the same time (a track holds one value per instant). */
export function addPoint(track: KeyTrack, point: { t: number; v: number; ease?: KeyEase }): KeyTrack {
  if (!isFiniteNumber(point.t) || !isFiniteNumber(point.v)) {
    throw new KeyframeError('BAD_VALUE', 'a point needs a finite t and v');
  }
  const easeName = point.ease ?? 'linear';
  if (!isEase(easeName)) throw new KeyframeError('BAD_EASE', `unknown easing '${String(easeName)}'`);
  const rest = track.points.filter((p) => Math.abs(p.t - point.t) > 1e-9);
  return { prop: track.prop, points: sortPoints([...rest, { t: point.t, v: point.v, ease: easeName }]) };
}

/** Removes one point; null means the track is now empty and the caller should drop it. */
export function removePoint(track: KeyTrack, index: number): KeyTrack | null {
  if (index < 0 || index >= track.points.length) {
    throw new KeyframeError('BAD_POINT', `no point ${index} on '${track.prop}'`);
  }
  const points = track.points.filter((_, i) => i !== index);
  return points.length === 0 ? null : { prop: track.prop, points };
}

/** Moves one point (both t and v); it re-sorts, so dragging a point past its neighbour is allowed. */
export function movePoint(track: KeyTrack, index: number, t: number, v: number): KeyTrack {
  if (index < 0 || index >= track.points.length) {
    throw new KeyframeError('BAD_POINT', `no point ${index} on '${track.prop}'`);
  }
  if (!isFiniteNumber(t) || !isFiniteNumber(v)) {
    throw new KeyframeError('BAD_VALUE', 'a point needs a finite t and v');
  }
  if (t < 0) throw new KeyframeError('BAD_VALUE', 'a keyframe cannot sit before the item starts');
  const points = track.points.map((p, i) => (i === index ? { ...p, t, v } : p));
  return { prop: track.prop, points: sortPoints(points) };
}

export function setEase(track: KeyTrack, index: number, easeName: KeyEase): KeyTrack {
  if (index < 0 || index >= track.points.length) {
    throw new KeyframeError('BAD_POINT', `no point ${index} on '${track.prop}'`);
  }
  if (!isEase(easeName)) throw new KeyframeError('BAD_EASE', `unknown easing '${String(easeName)}'`);
  return {
    prop: track.prop,
    points: track.points.map((p, i) => (i === index ? { ...p, ease: easeName } : p)),
  };
}

/** The value the editor starts a new track from: the property's neutral value. */
export const neutralValue = (prop: KeyProp): number => DEFAULT_STATE[prop];

/** A vertical window for the curve view: the property's own scale, widened to hold every point with a margin. */
export function valueWindow(prop: KeyProp, points: readonly KeyPoint[]): { min: number; max: number } {
  const [lo, hi] = PROP_RANGES[prop];
  let min = neutralValue(prop);
  let max = neutralValue(prop);
  for (const p of points) {
    min = Math.min(min, p.v);
    max = Math.max(max, p.v);
  }
  min = Math.max(lo, min);
  max = Math.min(hi, max);
  if (max - min < 1e-6) {
    const pad = Math.max(0.5, Math.abs(max) * 0.1);
    min = Math.max(lo, min - pad);
    max = Math.min(hi, max + pad);
  } else {
    const pad = (max - min) * 0.1;
    min = Math.max(lo, min - pad);
    max = Math.min(hi, max + pad);
  }
  return { min, max };
}

export interface CurveSample {
  t: number;
  v: number;
}

/** Samples the curve across [0, duration] for the view. A missing track is a flat neutral line. */
export function sampleTrack(
  track: KeyTrack | undefined,
  prop: KeyProp,
  duration: number,
  samples = 64,
): CurveSample[] {
  const n = Math.max(2, Math.floor(samples));
  const span = Math.max(duration, 1e-6);
  const out: CurveSample[] = [];
  for (let i = 0; i < n; i++) {
    const t = (span * i) / (n - 1);
    out.push({ t, v: track ? evalTrack(track, t) : neutralValue(prop) });
  }
  return out;
}

export interface CurveGeometry {
  /** The polyline points as an SVG path ("M x y L x y ..."). */
  path: string;
  /** Each keyframe as a pixel position, in track order. */
  points: Array<{ x: number; y: number; index: number }>;
}

/** The curve as SVG coordinates in a width x height box (t across, value up). */
export function curveGeometry(
  track: KeyTrack | undefined,
  prop: KeyProp,
  duration: number,
  width: number,
  height: number,
  samples = 64,
): CurveGeometry {
  const window = valueWindow(prop, track ? track.points : []);
  const span = Math.max(duration, 1e-6);
  const range = Math.max(window.max - window.min, 1e-6);
  const xOf = (t: number): number => (Math.max(0, Math.min(span, t)) / span) * width;
  const yOf = (v: number): number =>
    height - ((Math.max(window.min, Math.min(window.max, v)) - window.min) / range) * height;
  const pts = sampleTrack(track, prop, duration, samples).map((s) => `${xOf(s.t)} ${yOf(s.v)}`);
  const path = pts.length === 0 ? '' : `M ${pts[0]}${pts.slice(1).map((p) => ` L ${p}`).join('')}`;
  const points = (track?.points ?? []).map((p, index) => ({ x: xOf(p.t), y: yOf(p.v), index }));
  return { path, points };
}

/** The job form: a LIST of tracks in property order (a list survives a JSON round-trip in order, as P42 requires). */
export function toCfgTracks(tracks: KeyTracks): KeyTrack[] {
  const out: KeyTrack[] = [];
  for (const prop of PROPS) {
    const tr = tracks[prop];
    if (tr && tr.points.length > 0) out.push({ prop: tr.prop, points: tr.points.map((p) => ({ ...p })) });
  }
  return out;
}

export const tracksEmpty = (tracks: KeyTracks): boolean =>
  Object.values(tracks).every((tr) => !tr || tr.points.length === 0);
