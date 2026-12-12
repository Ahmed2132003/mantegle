// @vitest-environment node
// The keyframe editor's model: the evaluator is checked against the shipped parity table in catalog.test.ts, and this file
// covers the editing operations the curve view uses (add, remove, move, ease, the job's list form, the curve geometry).
import { describe, expect, test } from 'vitest';
import {
  KeyframeError,
  addPoint,
  cleanTracks,
  curveGeometry,
  ease,
  evalTrack,
  movePoint,
  removePoint,
  sampleTrack,
  setEase,
  stateWithTracks,
  toCfgTracks,
  tracksEmpty,
  valueWindow,
} from './keyframes';
import type { KeyTrack } from './keyframes';

const track = (): KeyTrack => ({
  prop: 'x',
  points: [
    { t: 0, v: 0, ease: 'linear' },
    { t: 2, v: 200, ease: 'linear' },
  ],
});

describe('easing', () => {
  test('every named ease maps 0 to 0 and 1 to 1, and clamps its input', () => {
    for (const name of ['linear', 'ease-in', 'ease-out', 'cubic', 'back'] as const) {
      expect(ease(0, name)).toBeCloseTo(0, 9);
      expect(ease(1, name)).toBeCloseTo(1, 9);
      expect(ease(-3, name)).toBeCloseTo(0, 9);
      expect(ease(5, name)).toBeCloseTo(1, 9);
    }
    expect(ease(0.5, 'ease-in')).toBeCloseTo(0.25, 9);
    expect(ease(0.5, 'cubic')).toBeCloseTo(0.5, 9);
    expect(() => ease(0.5, 'bounce' as never)).toThrow(KeyframeError);
  });
});

describe('the model', () => {
  test('values are held outside the points and eased inside', () => {
    const tr = track();
    expect(evalTrack(tr, -1)).toBe(0);
    expect(evalTrack(tr, 1)).toBe(100);
    expect(evalTrack(tr, 9)).toBe(200);
  });

  test('cleanTracks accepts the list and the mapping form, sorts, and refuses bad input', () => {
    const list = cleanTracks([
      { prop: 'x', points: [{ t: 2, v: 5 }, { t: 0, v: 1 }] },
    ]);
    expect(list.x?.points.map((p) => p.t)).toEqual([0, 2]);
    const mapping = cleanTracks({ opacity: { points: [{ t: 0, v: 1, ease: 'cubic' }] } });
    expect(mapping.opacity?.prop).toBe('opacity');
    expect(() => cleanTracks([{ prop: 'glow', points: [{ t: 0, v: 1 }] }])).toThrow(/unknown keyframe property/);
    expect(() => cleanTracks([{ prop: 'x', points: [] }])).toThrow(/at least one point/);
    expect(() => cleanTracks([{ prop: 'x', points: [{ t: 0, v: 'a' }] }])).toThrow(/finite/);
    expect(() => cleanTracks([{ prop: 'x', points: [{ t: 0, v: 1, ease: 'wobble' }] }])).toThrow(/easing/);
  });

  test('adding a point at an existing time replaces its value, and keeps the list sorted', () => {
    const tr = addPoint(track(), { t: 1, v: 50, ease: 'cubic' });
    expect(tr.points.map((p) => [p.t, p.v, p.ease])).toEqual([
      [0, 0, 'linear'],
      [1, 50, 'cubic'],
      [2, 200, 'linear'],
    ]);
    const replaced = addPoint(tr, { t: 1, v: 80 });
    expect(replaced.points).toHaveLength(3);
    expect(replaced.points[1].v).toBe(80);
    expect(evalTrack(replaced, 1)).toBe(80);
  });

  test('removing the last point returns null (the caller drops the track)', () => {
    const one: KeyTrack = { prop: 'scale', points: [{ t: 0, v: 1, ease: 'linear' }] };
    expect(removePoint(one, 0)).toBeNull();
    expect(removePoint(track(), 1)?.points).toHaveLength(1);
    expect(() => removePoint(track(), 5)).toThrow(/no point 5/);
  });

  test('moving a point past its neighbour re-sorts, and a negative time is refused', () => {
    const tr = movePoint(track(), 0, 3, 10);
    expect(tr.points.map((p) => p.t)).toEqual([2, 3]);
    expect(() => movePoint(track(), 0, -1, 10)).toThrow(/before the item starts/);
  });

  test('setting an ease only touches that point', () => {
    const tr = setEase(track(), 0, 'back');
    expect(tr.points[0].ease).toBe('back');
    expect(tr.points[1].ease).toBe('linear');
  });

  test('the job form is a list in property order and an empty set is empty', () => {
    const list = toCfgTracks({
      y: { prop: 'y', points: [{ t: 0, v: 3, ease: 'linear' }] },
      x: { prop: 'x', points: [{ t: 0, v: 1, ease: 'linear' }] },
    });
    expect(list.map((t) => t.prop)).toEqual(['x', 'y']);
    expect(tracksEmpty({})).toBe(true);
    expect(tracksEmpty({ x: { prop: 'x', points: [] } })).toBe(true);
    expect(tracksEmpty({ x: { prop: 'x', points: [{ t: 0, v: 1, ease: 'linear' }] } })).toBe(false);
  });

  test('stateWithTracks applies the tracks and clamps scale and opacity like Python', () => {
    const st = { alpha: 0.5, dx: 1, dy: 2, scale: 1, rotation: 0 };
    const out = stateWithTracks(
      st,
      {
        x: { prop: 'x', points: [{ t: 0, v: 40, ease: 'linear' }] },
        scale: { prop: 'scale', points: [{ t: 0, v: 0, ease: 'linear' }] },
        opacity: { prop: 'opacity', points: [{ t: 0, v: 3, ease: 'linear' }] },
      },
      0,
    );
    expect(out.dx).toBe(40);
    expect(out.dy).toBe(2);
    expect(out.scale).toBe(0.01);
    expect(out.alpha).toBe(0.5);
  });
});

describe('the curve view', () => {
  test('a window always holds the points and never collapses', () => {
    const w = valueWindow('x', track().points);
    expect(w.min).toBeLessThan(0);
    expect(w.max).toBeGreaterThan(200);
    const flat = valueWindow('opacity', []);
    expect(flat.max).toBeGreaterThan(flat.min);
  });

  test('samples span 0..duration, and the geometry puts the points inside the box', () => {
    const samples = sampleTrack(track(), 'x', 4, 9);
    expect(samples[0].t).toBe(0);
    expect(samples[samples.length - 1].t).toBeCloseTo(4, 9);
    const geo = curveGeometry(track(), 'x', 4, 200, 100);
    expect(geo.points).toHaveLength(2);
    for (const p of geo.points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(200);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(100);
    }
    expect(geo.path.startsWith('M ')).toBe(true);
    expect(geo.path).toContain(' L ');
    // A missing track is a flat line at the neutral value, not an error.
    expect(curveGeometry(undefined, 'opacity', 4, 200, 100).points).toHaveLength(0);
  });
});
