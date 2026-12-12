// Data the inspector panels are built from (P44). Every list here MIRRORS a shipped manifest, and catalog.test.ts reads
// manifests/transitions.json, manifests/colour.json and manifests/keyframes.json from the repo and fails if they drift:
// the panel cannot offer a transition, a colour key or a preset the renderer does not accept.
import { TRANSITIONS } from '../../engine-ts/timeline';
import type { TransitionType } from '../../engine-ts/timeline';

export const TRANSITION_DEFAULT_DURATION = 0.5;
export const TRANSITION_MAX_DURATION = 10;

export interface TransitionEntry {
  id: TransitionType;
  /** The ffmpeg xfade name ('' for a hard cut). */
  xfade: string;
}

/** manifests/transitions.json items, in manifest order (the renderer's names are the ids). */
export const TRANSITION_CATALOGUE: readonly TransitionEntry[] = [
  { id: 'none', xfade: '' },
  { id: 'fade', xfade: 'fade' },
  { id: 'fadeblack', xfade: 'fadeblack' },
  { id: 'dissolve', xfade: 'dissolve' },
  { id: 'wipeleft', xfade: 'wipeleft' },
  { id: 'wiperight', xfade: 'wiperight' },
  { id: 'wipeup', xfade: 'wipeup' },
  { id: 'wipedown', xfade: 'wipedown' },
  { id: 'slideleft', xfade: 'slideleft' },
  { id: 'slideright', xfade: 'slideright' },
  { id: 'circleopen', xfade: 'circleopen' },
  { id: 'zoomin', xfade: 'zoomin' },
];

export type ColourKey =
  | 'brightness'
  | 'contrast'
  | 'saturation'
  | 'gamma'
  | 'temperature'
  | 'tint'
  | 'vignette'
  | 'sharpen';

/** mt.colour.RANGES, in mt.colour's chain order (manifests/colour.json "order"). */
export const COLOUR_RANGES: Readonly<Record<ColourKey, readonly [number, number]>> = {
  brightness: [-1.0, 1.0],
  contrast: [0.0, 4.0],
  saturation: [0.0, 4.0],
  gamma: [0.1, 10.0],
  temperature: [-100.0, 100.0],
  tint: [-100.0, 100.0],
  vignette: [0.0, 1.0],
  sharpen: [0.0, 2.0],
};

export const COLOUR_ORDER: readonly ColourKey[] = [
  'brightness',
  'contrast',
  'saturation',
  'gamma',
  'temperature',
  'tint',
  'vignette',
  'sharpen',
];

/** mt.colour.PRESETS - a preset expands UNDER the explicit keys, so an explicit value always wins. */
export const COLOUR_PRESETS: Readonly<Record<string, Readonly<Record<ColourKey, number>>>> = {
  none: {} as Record<ColourKey, number>,
  cinematic: { contrast: 1.12, saturation: 0.92, temperature: -8, vignette: 0.25 } as Record<ColourKey, number>,
  warm: { temperature: 28, saturation: 1.05, brightness: 0.03 } as Record<ColourKey, number>,
  cool: { temperature: -28, saturation: 0.95 } as Record<ColourKey, number>,
  vivid: { saturation: 1.35, contrast: 1.1, sharpen: 0.4 } as Record<ColourKey, number>,
  mono: { saturation: 0.0, contrast: 1.15 } as Record<ColourKey, number>,
  faded: { contrast: 0.85, saturation: 0.8, brightness: 0.06, gamma: 1.1 } as Record<ColourKey, number>,
};

export const COLOUR_PRESET_IDS = Object.keys(COLOUR_PRESETS);

/** mt.colour's LUT extensions: lut3d reads .cube / .3dl (.dat and .m3d are the same family). */
export const LUT_EXTENSIONS = ['.cube', '.3dl', '.dat', '.m3d'] as const;

export const DEFAULT_COLOUR: Readonly<Record<ColourKey, number>> = {
  brightness: 0,
  contrast: 1,
  saturation: 1,
  gamma: 1,
  temperature: 0,
  tint: 0,
  vignette: 0,
  sharpen: 0,
};

export class ColourError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ColourError';
    this.code = code;
  }
}

export interface CleanColour {
  lut?: string;
  preset?: string;
  values: Partial<Record<ColourKey, number>>;
}

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && !Number.isNaN(v);

export function isLutPath(path: unknown): path is string {
  if (typeof path !== 'string' || path === '') return false;
  const dot = path.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = path.slice(dot).toLowerCase();
  return (LUT_EXTENSIONS as readonly string[]).includes(ext);
}

/** The validation half of mt.colour.clean_colour: a preset expands under the explicit keys, every key and range is checked,
 *  and only known keys survive. A wrong value throws before a command is built, so the project is never written. */
export function cleanColour(raw: unknown): CleanColour {
  if (raw === null || raw === undefined) return { values: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ColourError('BAD_COLOUR', 'colour must be an object');
  const src = raw as Record<string, unknown>;
  const out: CleanColour = { values: {} };
  const preset = src['preset'];
  if (preset !== undefined && preset !== null) {
    if (typeof preset !== 'string' || !(preset in COLOUR_PRESETS)) {
      throw new ColourError('BAD_PRESET', `unknown colour preset '${String(preset)}'`);
    }
    Object.assign(out.values, COLOUR_PRESETS[preset]);
    out.preset = preset;
  }
  for (const [key, value] of Object.entries(src)) {
    if (key === 'preset') continue;
    if (key === 'lut') {
      if (value === null || value === undefined || value === '') continue;
      if (typeof value !== 'string') throw new ColourError('BAD_LUT', 'lut must be a path string');
      if (!isLutPath(value)) {
        throw new ColourError('BAD_LUT', `a LUT must be one of ${LUT_EXTENSIONS.join(', ')}`);
      }
      out.lut = value;
      continue;
    }
    if (!(key in COLOUR_RANGES)) throw new ColourError('UNKNOWN_KEY', `unknown colour key '${key}'`);
    if (!isFiniteNumber(value)) throw new ColourError('OUT_OF_RANGE', `colour ${key} must be a number`);
    const [lo, hi] = COLOUR_RANGES[key as ColourKey];
    if (!(lo - 1e-9 <= value && value <= hi + 1e-9)) {
      throw new ColourError('OUT_OF_RANGE', `colour ${key} must be between ${lo} and ${hi}`);
    }
    out.values[key as ColourKey] = value;
  }
  return out;
}

/** The flat cfg object a grade is stored as (no keys at all for an empty grade). */
export function colourToCfg(clean: CleanColour): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (clean.lut !== undefined) out['lut'] = clean.lut;
  if (clean.preset !== undefined && clean.preset !== 'none') out['preset'] = clean.preset;
  for (const key of COLOUR_ORDER) {
    const v = clean.values[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** The value the panel shows for one key: the explicit value, else the preset's, else the neutral default. */
export function colourValue(
  cfg: Record<string, unknown> | undefined,
  key: ColourKey,
): number {
  if (cfg && isFiniteNumber(cfg[key])) return cfg[key] as number;
  const preset = cfg?.['preset'];
  if (typeof preset === 'string' && preset in COLOUR_PRESETS) {
    const v = COLOUR_PRESETS[preset][key];
    if (v !== undefined) return v;
  }
  return DEFAULT_COLOUR[key];
}

export { TRANSITIONS };
