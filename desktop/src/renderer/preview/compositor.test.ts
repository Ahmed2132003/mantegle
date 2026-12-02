// @vitest-environment node
import { expect, test } from 'vitest';
import fixture from '../../../test-fixtures/p18a-timeline.json';
import { SpriteCache, createCanvas2DBackend, preloadTimeline, renderFrame } from './compositor';
import type { Canvas2DLike, DrawParams, RenderBackend, RenderOptions, Timeline } from './compositor';

const base = fixture as unknown as Timeline;
const clone = (): Timeline => structuredClone(base);

async function frame(timeline: Timeline, t: number, extra: Partial<RenderOptions<string>> = {}) {
  const cache = new SpriteCache<string>(async (p) => p);
  await preloadTimeline(cache, timeline);
  const log: string[] = [];
  const params: Record<string, DrawParams> = {};
  const ctx: RenderBackend<string> = {
    clear: (w, h) => log.push(`clear ${w}x${h}`),
    draw: (tex, p) => {
      log.push(tex);
      params[tex] = p;
    },
  };
  const result = renderFrame(ctx, timeline, t, {
    sprites: cache,
    captionPainter: (_c, { group }) => log.push(`caption ${group.text}`),
    ...extra,
  });
  return { log, params, result };
}

const FULL = ['clear 100x200', 'bg.png', 'a.png', 'b.png', 'fg.png', 'caption hello world'];

test('draws_background_items_foreground_captions_in_order', async () => {
  const { log, result } = await frame(base, 1.25);
  expect(log).toEqual(FULL);
  expect(result).toEqual({ drawnItems: ['it000', 'it001'], missing: [], engineStillItems: [] });
});

test('applies_animation_offsets_and_opacity', async () => {
  const { params } = await frame(base, 1.25);
  expect(params['a.png']?.alpha).toBeCloseTo(0.5);
  expect(params['b.png']?.alpha).toBeCloseTo(0.875);
  expect(params['b.png']?.cx).toBeCloseTo(50);
  expect(params['b.png']?.cy).toBeCloseTo(102.5);
});

test('applies_scale_rotation_and_reveal', async () => {
  const tl = clone();
  Object.assign(tl.items[0]!, { anim: 'spin_in', start: 1, anim_dur: 0.5 });
  Object.assign(tl.items[1]!, { anim: 'reveal', rtl: true });
  const { params } = await frame(tl, 1.25);
  expect(params['a.png']?.scale).toBeCloseTo(0.875);
  expect(params['a.png']?.rotation).toBeCloseTo(33.75);
  expect(params['b.png']?.reveal).toBeCloseTo(0.875);
  expect(params['b.png']?.revealFromRight).toBe(true);
});

test('each_layer_toggle_hides_only_its_layer', async () => {
  const cases = [
    ['background', ['bg.png']],
    ['items', ['a.png', 'b.png']],
    ['foreground', ['fg.png']],
    ['captions', ['caption hello world']],
  ] as const;
  for (const [layer, hidden] of cases) {
    const { log } = await frame(base, 1.25, { layers: { [layer]: false } });
    expect(log).toEqual(FULL.filter((x) => !(hidden as readonly string[]).includes(x)));
  }
});

test('respects_time_windows_and_empty_layers', async () => {
  for (const t of [-1, 6]) {
    expect((await frame(base, t)).result.drawnItems).toEqual([]);
  }
  expect((await frame(base, 3)).result.drawnItems).toEqual(['it000']);
  const tl = clone();
  Object.assign(tl, { items: [], caption_groups: [], foreground_png: null });
  expect((await frame(tl, 1.25)).log).toEqual(['clear 100x200', 'bg.png']);
});

test('zero_and_negative_durations', async () => {
  const tl = clone();
  tl.items[1]!.anim_dur = 0;
  expect((await frame(tl, 1)).params['b.png']?.alpha).toBe(1);
  tl.items[1]!.anim_dur = -1;
  expect((await frame(tl, 1)).params['b.png']?.alpha).toBe(1);
  tl.items[1]!.end = 0.5;
  expect((await frame(tl, 1)).result.drawnItems).toEqual(['it000']);
});

test('unsupported_preset_is_reported_and_missing_preset_is_still', async () => {
  const tl = clone();
  tl.items[0]!.anim = null;
  tl.items[1]!.anim = 'not_a_preset';
  const { result } = await frame(tl, 1.25);
  expect(result.drawnItems).toEqual(['it000']);
  expect(result.engineStillItems).toEqual(['it001']);
});

test('missing_and_undrawable_textures_do_not_stop_the_frame', async () => {
  const cache = new SpriteCache<string>(async (p) => {
    if (p === 'a.png') throw new Error('decode failed');
    return p;
  });
  await preloadTimeline(cache, base);
  const drawn: string[] = [];
  const ctx: RenderBackend<string> = {
    clear: () => undefined,
    draw: (tex) => {
      if (tex === 'b.png') throw new Error('invalid texture');
      drawn.push(tex);
    },
  };
  const result = renderFrame(ctx, base, 1.25, { sprites: cache });
  expect(drawn).toEqual(['bg.png', 'fg.png']);
  expect(result.missing).toEqual(['a.png', 'b.png']);
  expect(cache.status('a.png')).toBe('failed');
});

test('sprite_cache_loads_once_and_disposes', async () => {
  let loads = 0;
  const disposed: string[] = [];
  const cache = new SpriteCache<string>(
    async (p) => {
      loads += 1;
      return p;
    },
    (x) => disposed.push(x),
  );
  await Promise.all([cache.load('x'), cache.load('x')]);
  await cache.load('x');
  expect(loads).toBe(1);
  cache.clear();
  expect(disposed).toEqual(['x']);
  expect(cache.status('x')).toBe('absent');
  const pending = cache.load('y');
  cache.clear();
  expect(await pending).toBeNull();
  expect(disposed).toEqual(['x', 'y']);
});

test('canvas_2d_backend_transforms_clips_and_restores', () => {
  const calls: string[] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args].join(' '));
    };
  const c: Canvas2DLike<string> = {
    globalAlpha: 1,
    save: rec('save'),
    restore: rec('restore'),
    clearRect: rec('clearRect'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    scale: rec('scale'),
    beginPath: rec('beginPath'),
    rect: rec('rect'),
    clip: rec('clip'),
    drawImage: rec('drawImage'),
  };
  createCanvas2DBackend(c).draw('s', {
    cx: 10,
    cy: 20,
    w: 8,
    h: 4,
    alpha: 0.5,
    scale: 2,
    rotation: 0,
    reveal: 0.25,
    revealFromRight: true,
  });
  expect(c.globalAlpha).toBe(0.5);
  expect(calls).toEqual([
    'save',
    'translate 10 20',
    'rotate 0',
    'scale 2 2',
    'beginPath',
    'rect 2 -2 2 4',
    'clip',
    'drawImage s -4 -2 8 4',
    'restore',
  ]);
});
