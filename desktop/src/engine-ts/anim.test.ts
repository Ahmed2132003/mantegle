// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  ANIMS,
  SUPPORTED_ANIM_PRESETS,
  animState,
  isSupportedAnim,
  itemProgress,
  outBack,
  outBounce,
  outCubic,
  previewSource,
  t4Pop,
} from './anim';
import type { AnimTiming } from './anim';

type Expected = [number, number, number, number, number, number | null];
interface Vectors {
  anims: string[];
  presets: string[];
  unknown: string[];
  easing: { fn: string; p: number; s: number | null; expected: number }[];
  states: { name: string | null; p: number; w: number; h: number; expected: Expected }[];
  progress: (AnimTiming & { t: number; expected: number })[];
}

const EXPORTER = fileURLToPath(
  new URL('../../../tools/mt_export_anim_vectors.py', import.meta.url),
);
const TOL = 1e-6;
const STILL = { alpha: 1, dx: 0, dy: 0, scale: 1, rotation: 0, reveal: null };

function exportVectors(): string {
  let error = '';
  for (const py of ['python', 'python3']) {
    const r = spawnSync(py, [EXPORTER], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (r.status === 0) return r.stdout;
    error += `${py}: ${r.error?.message ?? r.stderr}\n`;
  }
  throw new Error(`could not export animation vectors\n${error}`);
}

const raw = exportVectors();
const v = JSON.parse(raw) as Vectors;

const close = (a: number, b: number) => Math.abs(a - b) <= TOL;

test('supported_preset_list_matches_python_and_every_preset_has_samples', () => {
  expect([...ANIMS]).toEqual(v.anims);
  expect([...SUPPORTED_ANIM_PRESETS].sort()).toEqual(v.presets);
  const sampled = new Set(v.states.map((s) => s.name));
  for (const name of SUPPORTED_ANIM_PRESETS) expect(sampled.has(name)).toBe(true);
});

test('easing_helpers_match_python', () => {
  const fns: Record<string, (p: number, s: number | null) => number> = {
    out_cubic: (p) => outCubic(p),
    out_back: (p, s) => (s === null ? outBack(p) : outBack(p, s)),
    out_bounce: (p) => outBounce(p),
  };
  expect(v.easing.length).toBeGreaterThan(0);
  const bad = v.easing.filter((c) => !close(fns[c.fn]?.(c.p, c.s) ?? NaN, c.expected));
  expect(bad).toEqual([]);
});

test('anim_state_and_t4_pop_match_python', () => {
  expect(v.states.some((c) => c.name === 't4_pop' && c.p < 0)).toBe(true);
  const bad = v.states.filter((c) => {
    const s = animState(c.name, c.p, c.w, c.h);
    const [alpha, dx, dy, scale, rotation, reveal] = c.expected;
    const numbers =
      close(s.alpha, alpha) &&
      close(s.dx, dx) &&
      close(s.dy, dy) &&
      close(s.scale, scale) &&
      close(s.rotation, rotation);
    const rev =
      reveal === null || s.reveal === null ? s.reveal === reveal : close(s.reveal, reveal);
    return !(numbers && rev);
  });
  expect(bad).toEqual([]);
  expect(t4Pop(-0.5)).toEqual(animState('t4_pop', -0.5, 1080, 1920));
});

test('item_progress_matches_python_including_zero_duration_and_negative_time', () => {
  expect(v.progress.some((c) => c.anim_dur === 0)).toBe(true);
  expect(v.progress.some((c) => c.t < 0)).toBe(true);
  expect(v.progress.filter((c) => !close(itemProgress(c, c.t), c.expected))).toEqual([]);
});

test('unknown_and_missing_presets_are_still', () => {
  for (const name of v.unknown) {
    expect(isSupportedAnim(name)).toBe(false);
    expect(previewSource(name)).toBe('engine-still');
    expect(animState(name, 0.3, 1080, 1920)).toEqual(STILL);
  }
  for (const name of [null, undefined, 'none']) {
    expect(previewSource(name)).toBe('ts');
    expect(animState(name, 0.3, 1080, 1920)).toEqual(STILL);
    expect(itemProgress({ start: 0, end: 2, anim: name, anim_dur: 0.5, out: true }, -1)).toBe(1);
  }
});

test('exporter_is_deterministic', () => {
  expect(exportVectors() === raw).toBe(true);
}, 60000);
