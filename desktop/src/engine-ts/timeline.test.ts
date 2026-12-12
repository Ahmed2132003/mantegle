// @vitest-environment node
// Parity of the TypeScript timeline engine with mt/timeline.py. The Python side exports every case (a starting timeline, an
// operation sequence and the exact result, or the error code it must raise); this test replays them here.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  MAX_TRACKS,
  MIN_CLIP,
  MODEL_VERSION,
  TRACK_KINDS,
  TRANSITIONS,
  TimelineError,
  clipEnd,
  clipLength,
  composedDuration,
  move,
  normalise,
  place,
  resolveOverlaps,
  ripple,
  rippleDelete,
  snap,
  snapMove,
  snapTargets,
  split,
  trim,
} from './timeline';
import type { Clip, Timeline } from './timeline';

interface Case {
  name: string;
  timeline: Timeline;
  ops: { op: string; args: Record<string, unknown> }[];
  expected: Timeline | { error: string };
}
interface Vectors {
  version: number;
  constants: {
    MODEL_VERSION: number;
    MAX_TRACKS: number;
    MIN_CLIP: number;
    SPEED_MIN: number;
    MAX_SPEED: number;
    EPS: number;
    TRACK_KINDS: string[];
    TRANSITIONS: string[];
  };
  snap: { targets: number[]; thresholds: number[]; probes: number[]; expected: number[][] };
  cases: Case[];
}

const EXPORTER = fileURLToPath(new URL('../../../tools/mt_export_timeline_vectors.py', import.meta.url));
const TOL = 1e-6;

function exportVectors(): string {
  let error = '';
  for (const py of ['python', 'python3']) {
    const r = spawnSync(py, [EXPORTER], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status === 0) return r.stdout;
    error += `${py}: ${r.error?.message ?? r.stderr}\n`;
  }
  throw new Error(`could not export timeline vectors\n${error}`);
}

const v = JSON.parse(exportVectors()) as Vectors;

function applyOp(timeline: Timeline, op: string, a: Record<string, unknown>): Timeline {
  switch (op) {
    case 'place':
      return place(timeline, a.trackId as string, a.clip as Clip);
    case 'trim':
      return trim(timeline, a.clipId as string, a.side as 'in' | 'out', a.delta as number);
    case 'split':
      return split(timeline, a.clipId as string, a.at as number);
    case 'move':
      return move(timeline, a.clipId as string, a.start as number, (a.trackId as string | null) ?? null);
    case 'ripple':
      return ripple(timeline, a.clipId as string, a.delta as number);
    case 'ripple_delete':
      return rippleDelete(timeline, a.clipId as string);
    case 'resolve_overlaps':
      return resolveOverlaps(timeline, (a.strategy as 'push' | 'trim' | 'drop') ?? 'push');
    case 'snap_move':
      return snapMove(
        timeline,
        a.clipId as string,
        a.start as number,
        (a.threshold as number) ?? 0.15,
        (a.trackId as string | null) ?? null,
      );
    default:
      throw new TimelineError('BAD_OP', `unknown op '${op}'`);
  }
}

function runCase(c: Case): { result?: Timeline; error?: string } {
  let cur: Timeline;
  try {
    cur = normalise(c.timeline);
  } catch {
    cur = JSON.parse(JSON.stringify(c.timeline)) as Timeline; // the case starts from an overlapping timeline on purpose
  }
  for (const spec of c.ops) {
    try {
      cur = applyOp(cur, spec.op, spec.args ?? {});
    } catch (e) {
      if (e instanceof TimelineError) return { error: e.code };
      throw e;
    }
  }
  return { result: cur };
}

/** Compares two timelines numerically (order and ids included) and returns the first difference. */
function diff(a: unknown, b: unknown, path = ''): string | null {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= TOL ? null : `${path}: ${a} != ${b}`;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} != ${b.length}`;
    for (let i = 0; i < a.length; i += 1) {
      const d = diff(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Record<string, unknown>).sort();
    const kb = Object.keys(b as Record<string, unknown>).sort();
    if (ka.join(',') !== kb.join(',')) return `${path}: keys ${ka.join(',')} != ${kb.join(',')}`;
    for (const k of ka) {
      const d = diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return a === b ? null : `${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
}

test('constants_match_python', () => {
  expect(MODEL_VERSION).toBe(v.constants.MODEL_VERSION);
  expect(MAX_TRACKS).toBe(v.constants.MAX_TRACKS);
  expect(MIN_CLIP).toBe(v.constants.MIN_CLIP);
  expect([...TRACK_KINDS]).toEqual(v.constants.TRACK_KINDS);
  expect([...TRANSITIONS]).toEqual(v.constants.TRANSITIONS);
});

test('every_exported_case_replays_identically', () => {
  expect(v.cases.length).toBeGreaterThan(20);
  const failures: string[] = [];
  for (const c of v.cases) {
    const got = runCase(c);
    if ('error' in c.expected) {
      if (got.error !== c.expected.error) {
        failures.push(`${c.name}: expected error ${c.expected.error}, got ${got.error ?? 'a timeline'}`);
      }
      continue;
    }
    if (got.error) {
      failures.push(`${c.name}: expected a timeline, got error ${got.error}`);
      continue;
    }
    const d = diff(got.result, c.expected);
    if (d) failures.push(`${c.name}: ${d}`);
  }
  expect(failures).toEqual([]);
});

test('the_cases_cover_every_operation_and_both_outcomes', () => {
  const ops = new Set(v.cases.flatMap((c) => c.ops.map((o) => o.op)));
  expect([...ops].sort()).toEqual(
    ['move', 'place', 'resolve_overlaps', 'ripple', 'ripple_delete', 'snap_move', 'split', 'trim'].sort(),
  );
  expect(v.cases.some((c) => 'error' in c.expected)).toBe(true);
  expect(v.cases.some((c) => !('error' in c.expected))).toBe(true);
});

test('snap_matches_python_for_every_threshold', () => {
  expect(snapTargets(v.cases[0].timeline, 'v1')).toEqual(v.snap.targets);
  const failures: string[] = [];
  v.snap.thresholds.forEach((th, ti) => {
    v.snap.probes.forEach((probe, pi) => {
      const got = snap(probe, v.snap.targets, th);
      const want = v.snap.expected[ti][pi];
      if (Math.abs(got - want) > TOL) failures.push(`t=${probe} th=${th}: ${got} != ${want}`);
    });
  });
  expect(failures).toEqual([]);
});

test('clip_length_agrees_with_python_semantics', () => {
  // spot checks that do not need the exporter: speed, ramp and freeze lengths
  expect(clipLength({ id: 'a', src: 's', in: 0, out: 4, start: 0, speed: 0.5 })).toBeCloseTo(8, 9);
  expect(
    clipLength({
      id: 'a',
      src: 's',
      in: 0,
      out: 4,
      start: 0,
      ramp: [
        { at: 0, speed: 1 },
        { at: 2, speed: 2 },
      ],
    }),
  ).toBeCloseTo(3, 9);
  expect(clipLength({ id: 'a', src: 's', in: 0, out: 4, start: 0, freeze: { at: 1, duration: 1.5 } })).toBeCloseTo(1.5, 9);
  expect(clipEnd({ id: 'a', src: 's', in: 0, out: 2, start: 3 })).toBeCloseTo(5, 9);
  const tl: Timeline = {
    version: 1,
    tracks: [
      {
        id: 'v1',
        kind: 'video',
        clips: [
          { id: 'a', src: 's', in: 0, out: 4, start: 0, transitions: { out: { type: 'fade', duration: 1 } } },
          { id: 'b', src: 's', in: 0, out: 4, start: 4 },
        ],
      },
    ],
  };
  expect(composedDuration(tl)).toBeCloseTo(7, 9);
});
