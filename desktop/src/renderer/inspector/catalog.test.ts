// @vitest-environment node
// The inspector's data mirrors the shipped manifests: catalog.ts must agree with manifests/transitions.json,
// manifests/colour.json and manifests/keyframes.json, and the keyframe evaluator must reproduce the P42 parity table
// exactly. A manifest change without the desktop following it fails here instead of in the app.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  COLOUR_ORDER,
  COLOUR_PRESETS,
  COLOUR_PRESET_IDS,
  COLOUR_RANGES,
  LUT_EXTENSIONS,
  TRANSITION_CATALOGUE,
  TRANSITION_DEFAULT_DURATION,
  TRANSITION_MAX_DURATION,
  cleanColour,
  colourToCfg,
  colourValue,
  isLutPath,
} from './catalog';
import { EASES, PROPS, evalTrack } from './keyframes';
import { TRANSITIONS } from '../../engine-ts/timeline';

const repo = resolve(__dirname, '../../../..');
const manifest = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(repo, 'manifests', `${name}.json`), 'utf8')) as Record<string, unknown>;

describe('the inspector mirrors the shipped manifests', () => {
  test('transitions: the catalogue lists exactly the renderer ids, with their xfade names', () => {
    const m = manifest('transitions');
    const items = m['items'] as Array<{ id: string; xfade: string }>;
    expect(TRANSITION_CATALOGUE.map((t) => t.id)).toEqual(items.map((i) => i.id));
    expect(TRANSITION_CATALOGUE.map((t) => t.xfade)).toEqual(items.map((i) => i.xfade));
    expect(TRANSITION_CATALOGUE.map((t) => t.id)).toEqual([...TRANSITIONS]);
    expect(TRANSITION_DEFAULT_DURATION).toBe(m['default_duration']);
    expect(TRANSITION_MAX_DURATION).toBe(m['max_duration']);
  });

  test('colour: order, ranges and presets are the manifest values', () => {
    const m = manifest('colour');
    expect(['lut', ...COLOUR_ORDER]).toEqual(m['order']);
    const fields = m['fields'] as Array<{ path: string; min?: number; max?: number }>;
    for (const f of fields) {
      if (!(f.path in COLOUR_RANGES)) continue; // lut and preset are not numeric ranges
      const range = COLOUR_RANGES[f.path as keyof typeof COLOUR_RANGES];
      expect([range[0], range[1]]).toEqual([f.min, f.max]);
    }
    const presets = m['presets'] as Record<string, Record<string, number>>;
    expect([...COLOUR_PRESET_IDS].sort()).toEqual(Object.keys(presets).sort());
    for (const [name, values] of Object.entries(presets)) {
      expect({ ...(COLOUR_PRESETS[name] as Record<string, number>) }).toEqual(values);
    }
  });

  test('keyframes: props, eases and every parity sample come out of the TS evaluator exactly', () => {
    const m = manifest('keyframes');
    expect([...PROPS]).toEqual(m['props']);
    expect([...EASES]).toEqual(m['eases']);
    const parity = m['parity'] as {
      props: string[];
      eases: string[];
      tracks: Array<{
        prop: string;
        points: Array<{ t: number; v: number; ease: string }>;
        samples: Array<{ t: number; v: number }>;
      }>;
    };
    expect(parity.props).toEqual([...PROPS]);
    expect(parity.eases).toEqual([...EASES]);
    let checked = 0;
    for (const tr of parity.tracks) {
      const points = tr.points.map((p) => ({ t: p.t, v: p.v, ease: p.ease as (typeof EASES)[number] }));
      for (const s of tr.samples) {
        expect(evalTrack(points, s.t), `${tr.prop} at ${s.t}`).toBeCloseTo(s.v, 6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('colour validation (the panel cannot store what the engine refuses)', () => {
  test('a preset expands under the explicit keys, and an explicit value wins', () => {
    const clean = cleanColour({ preset: 'cinematic', brightness: 0.2 });
    expect(clean.preset).toBe('cinematic');
    expect(clean.values.brightness).toBe(0.2);
    expect(clean.values.contrast).toBe(1.12);
    const cfg = colourToCfg(clean);
    expect(cfg).toMatchObject({ preset: 'cinematic', brightness: 0.2, contrast: 1.12, vignette: 0.25 });
  });

  test('unknown keys, out-of-range values, unknown presets and a non-LUT path are refused', () => {
    expect(() => cleanColour({ glow: 1 })).toThrow(/unknown colour key/);
    expect(() => cleanColour({ contrast: 9 })).toThrow(/between/);
    expect(() => cleanColour({ preset: 'neon' })).toThrow(/unknown colour preset/);
    expect(() => cleanColour({ lut: 'look.png' })).toThrow(/LUT/);
    expect(isLutPath('C:\\clips\\look.CUBE')).toBe(true);
    expect(LUT_EXTENSIONS.length).toBe(4);
  });

  test('an empty grade is no keys at all, and the panel reads a preset value back', () => {
    expect(colourToCfg(cleanColour({}))).toEqual({});
    expect(colourToCfg(cleanColour(null))).toEqual({});
    expect(colourValue({ preset: 'mono' }, 'saturation')).toBe(0);
    expect(colourValue({ preset: 'mono', saturation: 1.5 }, 'saturation')).toBe(1.5);
    expect(colourValue(undefined, 'contrast')).toBe(1);
  });
});
