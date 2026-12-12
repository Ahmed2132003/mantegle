// @vitest-environment node
// Command generation per panel: every panel action must produce exactly one undoable cfg command, a rejected value must leave
// the project untouched, and a neutral value must remove its key (so a plain clip keeps rendering exactly as before).
import { describe, expect, test } from 'vitest';
import { applyEdit, createHistory, undo } from '../store/commandStack';
import type { History } from '../store/commandStack';
import {
  InspectorError,
  findClip,
  inspectorCommand,
  setColour,
  setKeyframes,
  setLut,
  setSpeed,
  setTransition,
} from './inspectorCommands';
import type { InspectorCommand, InspectorHost } from './inspectorCommands';

const clip = (id: string, start: number) => ({
  id,
  src: 'a.mp4',
  in: 1,
  out: 5,
  start,
  speed: 1,
});

const project = (): InspectorHost => ({
  job: {
    timeline: {
      version: 1,
      tracks: [{ id: 'v1', kind: 'video', clips: [clip('a', 0), clip('b', 5)] }],
    },
    texts: [{ start: 0, end: 4, text: 'hello' }],
    elements: [{ start: 1, end: 3 }],
  },
});

const run = (h: History<InspectorHost>, cmd: InspectorCommand, now = 1000): History<InspectorHost> =>
  applyEdit(h, cmd.recipe, { label: cmd.label, mergeKey: cmd.mergeKey, now });

const clipOf = (h: History<InspectorHost>, id = 'a') => findClip(h.present.job, id).clip;

describe('transitions', () => {
  test('setting an out transition writes the type and duration, undo clears it', () => {
    const h0 = createHistory(project());
    const h1 = run(h0, setTransition('a', 'out', 'fade', 0.75));
    expect(clipOf(h1).transitions).toEqual({ out: { type: 'fade', duration: 0.75 } });
    expect(h1.past).toHaveLength(1);
    expect(clipOf(undo(h1))).toEqual(clip('a', 0));
  });

  test('none and a zero duration both clear the side, and the last side removed drops the key', () => {
    const h1 = run(createHistory(project()), setTransition('a', 'out', 'wipeleft', 1));
    const h2 = run(h1, setTransition('a', 'in', 'dissolve', 0.4));
    expect(clipOf(h2).transitions).toEqual({
      out: { type: 'wipeleft', duration: 1 },
      in: { type: 'dissolve', duration: 0.4 },
    });
    const h3 = run(h2, setTransition('a', 'out', null));
    expect(clipOf(h3).transitions).toEqual({ in: { type: 'dissolve', duration: 0.4 } });
    const h4 = run(h3, setTransition('a', 'in', 'fade', 0));
    expect(clipOf(h4).transitions).toBeUndefined();
  });

  test('an unknown type or an out-of-range duration is refused before anything is written', () => {
    expect(() => setTransition('a', 'out', 'spiral' as never, 1)).toThrow(InspectorError);
    expect(() => setTransition('a', 'out', 'fade', 11)).toThrow(/0 to 10/);
    const h0 = createHistory(project());
    expect(run(h0, setTransition('a', 'out', 'fade', 0.5)).past).toHaveLength(1);
  });

  test('a clip that is not on the timeline is NOT_FOUND', () => {
    const h0 = createHistory(project());
    const cmd = setTransition('zz', 'out', 'fade', 1);
    expect(() => run(h0, cmd)).toThrow(/no clip 'zz'/);
    expect(() => findClip({}, 'a')).toThrow(/no timeline/);
  });
});

describe('speed', () => {
  test('a speed change writes the key, 1x removes it, and the command merges as one undo step', () => {
    const h0 = createHistory(project());
    const h1 = run(h0, setSpeed('a', { speed: 0.5 }));
    expect(clipOf(h1).speed).toBe(0.5);
    const h2 = run(h1, setSpeed('a', { speed: 2 }));
    expect(h2.past).toHaveLength(1); // same mergeKey inside the merge window
    const h3 = run(h2, setSpeed('a', { speed: 1 }));
    expect(clipOf(h3).speed).toBeUndefined();
    // All three edits merged into ONE step, so undo goes back to the project as it was before them.
    expect(clipOf(undo(h3)).speed).toBe(1);
    expect(h3.past).toHaveLength(1);
  });

  test('pitch, reverse, freeze and ramp are written, and their neutral values are removed', () => {
    const h1 = run(createHistory(project()), setSpeed('a', { pitch: 'shift', reverse: true }));
    expect(clipOf(h1).pitch).toBe('shift');
    expect(clipOf(h1).reverse).toBe(true);
    const h2 = run(h1, setSpeed('a', { freeze: { at: 2, duration: 1.5 } }));
    expect(clipOf(h2).freeze).toEqual({ at: 2, duration: 1.5 });
    const h3 = run(h2, setSpeed('a', { ramp: [{ at: 4, speed: 2 }, { at: 1, speed: 0.5 }] }));
    expect(clipOf(h3).ramp).toEqual([
      { at: 1, speed: 0.5 },
      { at: 4, speed: 2 },
    ]);
    const h4 = run(h3, setSpeed('a', { pitch: 'preserve', reverse: false, freeze: null, ramp: null }));
    expect(clipOf(h4).pitch).toBeUndefined();
    expect(clipOf(h4).reverse).toBeUndefined();
    expect(clipOf(h4).freeze).toBeUndefined();
    expect(clipOf(h4).ramp).toBeUndefined();
  });

  test('a freeze point outside the clip is clamped into the material, and bad speeds are refused', () => {
    const h1 = run(createHistory(project()), setSpeed('a', { freeze: { at: 99, duration: 1 } }));
    expect(clipOf(h1).freeze?.at).toBe(5);
    expect(() => setSpeed('a', { speed: 9 })).toThrow(/0.25x to 4x/);
    expect(() => setSpeed('a', { ramp: [{ at: 1, speed: 0.1 }] })).toThrow(/ramp speed/);
    expect(() => setSpeed('a', { pitch: 'up' as never })).toThrow(/pitch/);
    expect(() => setSpeed('a', { freeze: { at: 1, duration: 0 } })).toThrow(/freeze/);
  });
});

describe('colour', () => {
  test('a clip grade is written whole, and an empty grade removes the key', () => {
    const h1 = run(createHistory(project()), setColour({ clipId: 'a' }, { preset: 'warm' }));
    expect(clipOf(h1).colour).toMatchObject({ preset: 'warm', temperature: 28, saturation: 1.05 });
    const h2 = run(h1, setColour({ clipId: 'a' }, null));
    expect(clipOf(h2).colour).toBeUndefined();
  });

  test('the global grade writes job.colour, and a bad value is refused', () => {
    const h1 = run(createHistory(project()), setColour('global', { saturation: 0, contrast: 1.2 }));
    expect(h1.present.job.colour).toEqual({ saturation: 0, contrast: 1.2 });
    expect(() => setColour({ clipId: 'a' }, { contrast: 99 })).toThrow(/between/);
    expect(() => setColour('global', { glow: 1 })).toThrow(/unknown colour key/);
  });

  test('the LUT import stores the path, keeps the rest of the grade, and a bad path is refused', () => {
    const h1 = run(createHistory(project()), setColour({ clipId: 'a' }, { saturation: 1.4 }));
    const h2 = run(h1, setLut({ clipId: 'a' }, 'C:\\looks\\teal.cube'));
    expect(clipOf(h2).colour).toEqual({ saturation: 1.4, lut: 'C:\\looks\\teal.cube' });
    const h3 = run(h2, setLut({ clipId: 'a' }, ''));
    expect(clipOf(h3).colour).toEqual({ saturation: 1.4 });
    expect(() => setLut({ clipId: 'a' }, 'looks/teal.png')).toThrow(/\.cube/);
  });
});

describe('keyframes', () => {
  test('the tracks are written as a LIST in property order, and an empty set removes the key', () => {
    const h1 = run(
      createHistory(project()),
      setKeyframes('texts', 0, {
        y: { prop: 'y', points: [{ t: 1, v: 20, ease: 'linear' }] },
        x: {
          prop: 'x',
          points: [
            { t: 2, v: 100, ease: 'cubic' },
            { t: 0, v: 0, ease: 'linear' },
          ],
        },
      }),
    );
    expect(h1.present.job.texts?.[0]?.['keyframes']).toEqual([
      {
        prop: 'x',
        points: [
          { t: 0, v: 0, ease: 'linear' },
          { t: 2, v: 100, ease: 'cubic' },
        ],
      },
      { prop: 'y', points: [{ t: 1, v: 20, ease: 'linear' }] },
    ]);
    const h2 = run(h1, setKeyframes('texts', 0, {}), 5000);
    expect(h2.present.job.texts?.[0]?.['keyframes']).toBeUndefined();
    expect(h2.past).toHaveLength(2);
    expect(h1.present.job.texts?.[0]?.['keyframes']).toBeDefined();
  });

  test('an element index and a bad track are refused', () => {
    const h1 = run(createHistory(project()), setKeyframes('elements', 0, { opacity: { prop: 'opacity', points: [{ t: 0, v: 1, ease: 'linear' }] } }));
    expect(h1.present.job.elements?.[0]?.['keyframes']).toEqual([
      { prop: 'opacity', points: [{ t: 0, v: 1, ease: 'linear' }] },
    ]);
    expect(() => run(h1, setKeyframes('elements', 7, {}))).toThrow(/no elements\[7\]/);
    expect(() =>
      setKeyframes('texts', 0, { x: { prop: 'x', points: [{ t: 0, v: 1, ease: 'bounce' as never }] } }),
    ).toThrow(/easing/);
  });
});

describe('the dispatcher', () => {
  test('every panel operation is reachable from a serialised spec', () => {
    const h0 = createHistory(project());
    const cmds: InspectorCommand[] = [
      inspectorCommand({ op: 'transition', clipId: 'a', side: 'out', type: 'fade', duration: 1 }),
      inspectorCommand({ op: 'speed', clipId: 'a', patch: { speed: 2 } }),
      inspectorCommand({ op: 'colour', clipId: 'a', patch: { contrast: 1.3 } }),
      inspectorCommand({ op: 'lut', clipId: 'a', path: 'a.cube' }),
      inspectorCommand({ op: 'keyframes', kind: 'texts', index: 0, tracks: {} }),
    ];
    let h = h0;
    for (const c of cmds) h = run(h, c);
    const a = clipOf(h);
    expect(a.transitions?.out).toEqual({ type: 'fade', duration: 1 });
    expect(a.speed).toBe(2);
    expect(a.colour).toMatchObject({ contrast: 1.3, lut: 'a.cube' });
    expect(() => inspectorCommand({ op: 'nope' } as never)).toThrow(/unknown inspector operation/);
  });
});

test.each([
  ['layers', { layers: [{ path: 'logo.png' }] }],
  ['video_layers', { video_layers: [{ path: 'broll.mp4', start: 1, end: 7 }] }],
  ['cards', { cards: [{ l1: 'HUD' }] }],
  ['t2.cards', { t2: { cards: [{ media: 'card.png' }] } }],
  ['t3.cards', { t3: { cards: [{ media: 'card.mp4' }] } }],
  ['t4.cards', { t4: { cards: { on: true, cards: [{ media: 'card.mp4' }] } } }],
  ['t4.cards', { t4: { cards: { media: 'original' } } }],
] as const)('writes and undoes tracks at the %s item path', (kind, data) => {
  const src = { job: structuredClone(data) } as InspectorHost;
  const original = structuredClone(src);
  const tracks = { x: { prop: 'x' as const, points: [{ t: 0, v: 120, ease: 'linear' as const }] } };
  const h = run(createHistory(src), setKeyframes(kind, 0, tracks));
  expect(h.present).not.toEqual(original);
  expect(JSON.stringify(h.present)).toContain('"keyframes":[{"prop":"x"');
  expect(undo(h).present).toEqual(original);
});
