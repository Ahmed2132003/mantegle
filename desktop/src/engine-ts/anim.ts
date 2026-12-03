// TypeScript port of mt.anim (anim_state + easing) and mt.draw.Item.progress.
// Python is the reference: keep operation order identical and never round.

export const ANIMS = [
  'fade',
  'slide_up',
  'slide_down',
  'slide_left',
  'slide_right',
  'zoom_in',
  'pop',
  'spin_in',
  'reveal',
  'drop',
] as const;

export const SUPPORTED_ANIM_PRESETS = [
  ...ANIMS,
  'none',
  't4_pop',
  'tile_up',
  'card_r',
  'card_l',
] as const;

export type AnimPreset = (typeof SUPPORTED_ANIM_PRESETS)[number];

export type PreviewSource = 'ts' | 'engine-still';

export interface AnimState {
  alpha: number;
  dx: number;
  dy: number;
  scale: number;
  rotation: number;
  reveal: number | null;
}

/** Timing fields of one item from the engine's export_timeline. */
export interface AnimTiming {
  start: number;
  end: number;
  anim?: string | null;
  anim_dur: number;
  out: boolean;
}

// Python's two-argument min/max (they differ from Math.min/Math.max on NaN).
const pyMin = (a: number, b: number): number => (b < a ? b : a);
const pyMax = (a: number, b: number): number => (b > a ? b : a);

export function outCubic(p: number): number {
  return 1 - (1 - p) ** 3;
}

export function outBack(p: number, s = 1.70158): number {
  const q = p - 1;
  return 1 + (s + 1) * q ** 3 + s * q ** 2;
}

export function outBounce(p: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (p < 1 / d1) return n1 * p * p;
  if (p < 2 / d1) {
    const q = p - 1.5 / d1;
    return n1 * q * q + 0.75;
  }
  if (p < 2.5 / d1) {
    const q = p - 2.25 / d1;
    return n1 * q * q + 0.9375;
  }
  const q = p - 2.625 / d1;
  return n1 * q * q + 0.984375;
}

function state(
  alpha = 1.0,
  dx = 0,
  dy = 0,
  scale = 1.0,
  rotation = 0.0,
  reveal: number | null = null,
): AnimState {
  return { alpha, dx, dy, scale, rotation, reveal };
}

/** T4 tiles: 0 <= p < 1 pops in (overshoot + fade); p < 0 is a pure fade of -p. */
export function t4Pop(p: number): AnimState {
  const alpha = p >= 1 ? 1.0 : p < 0 ? pyMin(1.0, -p) : pyMin(1.0, p * 4);
  const scale = p >= 1 || p < 0 ? 1.0 : pyMax(0.01, outBack(p));
  return state(alpha, 0, 0, scale);
}

/** p: 0 (hidden) -> 1 (fully shown). Unknown presets return the still state. */
export function animState(
  name: string | null | undefined,
  p: number,
  W: number,
  H: number,
): AnimState {
  if (name === 't4_pop') return t4Pop(p);
  if (name === null || name === undefined || name === 'none' || p >= 1) return state();
  const c = pyMax(0.0, p);
  const e = outCubic(c);
  switch (name) {
    case 'fade':
      return state(e);
    case 'slide_up':
      return state(e, 0, (1 - e) * 0.1 * H);
    case 'slide_down':
      return state(e, 0, -(1 - e) * 0.1 * H);
    case 'slide_left':
      return state(e, (1 - e) * 0.18 * W);
    case 'slide_right':
      return state(e, -(1 - e) * 0.18 * W);
    case 'zoom_in':
      return state(pyMin(1.0, c * 2), 0, 0, 0.4 + 0.6 * e);
    case 'pop':
      return state(pyMin(1.0, c * 4), 0, 0, pyMax(0.01, outBack(c)));
    case 'spin_in':
      return state(e, 0, 0, pyMax(0.01, e), (1 - e) * 270.0);
    case 'reveal':
      return state(1.0, 0, 0, 1.0, 0.0, e);
    case 'drop':
      return state(pyMin(1.0, c * 5), 0, -(1 - outBounce(c)) * 0.22 * H);
    case 'tile_up':
      return state(pyMin(1.0, c * 2.5), 0, (1 - e) * 60.0);
    case 'card_r':
    case 'card_l': {
      const s = name === 'card_r' ? 1.0 : -1.0;
      const b = outBack(c, 1.1);
      return state(pyMin(1.0, c * 3.5), s * (1 - b) * 0.2 * W, 0, 1.0, s * (1 - b) * 10.0);
    }
    default:
      return state();
  }
}

/** Port of mt.draw.Item.progress for timeline time t (seconds). A missing anim is still. */
export function itemProgress(item: AnimTiming, t: number): number {
  const L = item.end - item.start;
  const d = pyMin(item.anim_dur, item.out ? L / 2 : L);
  if (d <= 1e-6 || item.anim === null || item.anim === undefined || item.anim === 'none') {
    return 1.0;
  }
  const pin = (t - item.start) / d;
  if (item.out) return pyMax(0.0, pyMin(pyMin(1.0, pin), (item.end - t) / d));
  return pyMax(0.0, pyMin(1.0, pin));
}

export function isSupportedAnim(name: string | null | undefined): boolean {
  if (name === null || name === undefined) return true;
  return (SUPPORTED_ANIM_PRESETS as readonly string[]).includes(name);
}

/** Where a preview of this preset must come from: the TS port or a still from the Python engine. */
export function previewSource(name: string | null | undefined): PreviewSource {
  return isSupportedAnim(name) ? 'ts' : 'engine-still';
}
