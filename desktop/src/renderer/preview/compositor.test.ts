// @vitest-environment node
import { expect, test } from 'vitest';
import { SpriteCache, createCanvas2DBackend, preloadTimeline, renderFrame } from './compositor';
import type {
  Canvas2DLike,
  DrawParams,
  RenderBackend,
  RenderOptions,
  Timeline,
} from './compositor';

const base: Timeline = {
  version: 'mt-engine-p10.1',
  canvas: { w: 100, h: 200 },
  duration: 5,
  video_box: { x: 0, y: 0, w: 100, h: 200 },
  background: { type: 'color', value: '#000000' },
  background_png: 'bg.png',
  foreground_png: 'fg.png',
  items: [
    {
      id: 'it000',
      sprite_png: 'a.png',
      start: 0,
      end: 6,
      cx: 30,
      cy: 40,
      anim: 'none',
      anim_dur: 0.6,
      out: false,
      opacity: 0.5,
      rtl: false,
      w: 20,
      h: 10,
    },
    {
      id: 'it001',
      sprite_png: 'b.png',
      start: 1,
      end: 3,
      cx: 50,
      cy: 100,
      anim: 'slide_up',
      anim_dur: 0.5,
      out: true,
      opacity: 1,
      rtl: false,
      w: 40,
      h: 20,
    },
  ],
  caption_groups: [
    {
      stream: 0,
      ref: 'box',
      mode: 'words',
      groups: [
        {
          start: 1,
          end: 2,
          words: [
            ['hello', false],
            ['world', true],
          ],
          text: 'hello world',
        },
      ],
    },
  ],
  cache_dir: '.',
};
const clone = (): Timeline => structuredClone(base);

async function frame(timeline: Timeline, t: number, extra: Partial<RenderOptions<string>> = {}) {
  const cache = new SpriteCache<string>(async (p) => p);
  await preloadTimeline(cache, timeline);
  const log: string[] = [];
  const params: Record<string, DrawParams> = {};
  const ctx: RenderBackend<string> = {
    clear: (w, h) => log.push(`clear ${w}x${h}`),
    fill: (r, color) => log.push(`fill ${r.x} ${r.y} ${r.w} ${r.h} ${color}`),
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

const FULL = ['clear 100x200', 'bg.png', 'fg.png', 'a.png', 'b.png', 'caption hello world'];

test('draws_background_items_foreground_captions_in_order', async () => {
  const { log, result } = await frame(base, 1.25);
  expect(log).toEqual(FULL);
  expect(result).toEqual({ drawnItems: ['it000', 'it001'], missing: [], engineStillItems: [] });
});

test('applies_animation_offsets_and_opacity', async () => {
  const { params } = await frame(base, 1.25);
  expect(params['a.png']?.alpha).toBeCloseTo(0.5);
  expect(params['a.png']?.dest).toEqual({ x: 20, y: 35, w: 20, h: 10 });
  expect(params['b.png']?.alpha).toBeCloseTo(0.875);
  expect(params['b.png']?.dest).toEqual({ x: 30, y: 92, w: 40, h: 20 });
});

test('applies_integer_scale_rotation_and_rtl_reveal', async () => {
  const tl = clone();
  Object.assign(tl.items[0]!, { anim: 'spin_in', start: 1, anim_dur: 0.5 });
  Object.assign(tl.items[1]!, { anim: 'reveal', rtl: true });
  const { params } = await frame(tl, 1.25);
  expect(params['a.png']?.alpha).toBeCloseTo(0.4375);
  expect(params['a.png']?.rotation).toBeCloseTo(33.75);
  expect(params['a.png']?.dest).toEqual({ x: 21, y: 36, w: 17, h: 8 });
  expect(params['b.png']?.src).toEqual({ x: 5, y: 0, w: 35, h: 20 });
  expect(params['b.png']?.dest).toEqual({ x: 35, y: 90, w: 35, h: 20 });
});

test('video_layer_sits_between_background_and_foreground', async () => {
  const box = { x: 10, y: 20, w: 80, h: 100, mode: 'fit' };
  const placeholder = await frame(base, 1.25, { video: { box } });
  expect(placeholder.log.slice(0, 4)).toEqual([
    'clear 100x200',
    'bg.png',
    'fill 10 20 80 100 rgb(128, 128, 128)',
    'fg.png',
  ]);
  const size = { w: 40, h: 20 };
  const fit = await frame(base, 1.25, { video: { box, texture: 'v', size } });
  expect(fit.log.slice(1, 4)).toEqual(['bg.png', 'v', 'fg.png']);
  expect(fit.params['v']?.dest).toEqual({ x: 10, y: 50, w: 80, h: 40 });
  const fill = await frame(base, 1.25, {
    video: { box: { ...box, mode: 'fill' }, texture: 'v', size },
  });
  expect(fill.params['v']?.src).toEqual({ x: 12, y: 0, w: 16, h: 20 });
  expect(fill.params['v']?.dest).toEqual({ x: 10, y: 20, w: 80, h: 100 });
  const hidden = await frame(base, 1.25, { video: { box }, layers: { video: false } });
  expect(hidden.log).toEqual(FULL);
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
    fill: () => undefined,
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

test('canvas_2d_backend_draws_rotated_source_rects_and_fills', () => {
  const calls: string[] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args].join(' '));
    };
  const c: Canvas2DLike<string> = {
    globalAlpha: 1,
    fillStyle: '',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    save: rec('save'),
    restore: rec('restore'),
    clearRect: rec('clearRect'),
    fillRect: rec('fillRect'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    drawImage: rec('drawImage'),
  };
  const backend = createCanvas2DBackend(c);
  backend.draw('s', {
    src: { x: 5, y: 0, w: 35, h: 20 },
    dest: { x: 35, y: 90, w: 35, h: 20 },
    alpha: 0.5,
    rotation: 90,
  });
  backend.fill({ x: 1, y: 2, w: 3, h: 4 }, 'red');
  expect(c.globalAlpha).toBe(0.5);
  expect(c.imageSmoothingEnabled).toBe(true);
  expect(calls).toEqual([
    'save',
    'translate 52.5 100',
    `rotate ${(-90 * Math.PI) / 180}`,
    'drawImage s 5 0 35 20 -17.5 -10 35 20',
    'restore',
    'save',
    'fillRect 1 2 3 4',
    'restore',
  ]);
});

test('applies exported keyframes from the original local clock of a split sprite', async () => {
  const tl = clone();
  Object.assign(tl.items[0]!, {
    start: 2, keyframe_start: 0,
    keyframes: {
      x: { prop: 'x', points: [{ t: 0, v: 0, ease: 'linear' }, { t: 4, v: 40, ease: 'linear' }] },
      opacity: { prop: 'opacity', points: [{ t: 0, v: 0.4, ease: 'linear' }] },
    },
  });
  const { params } = await frame(tl, 2.5);
  expect(params['a.png']?.dest.x).toBe(45);
  expect(params['a.png']?.alpha).toBeCloseTo(0.2);
});

test('draws keyed video overlay thumbnails on the right side of the foreground plate', async () => {
  const tl = clone();
  const common = {
    ...tl.items[0]!, start: 1, end: 3, opacity: 1, fade: 0.5,
    keyframes: { x: { prop: 'x' as const, points: [{ t: 0, v: 20, ease: 'linear' as const }] } },
  };
  tl.video_overlays = [
    { ...common, id: 'under', sprite_png: 'under.png', under_fg: true },
    { ...common, id: 'over', sprite_png: 'over.png', under_fg: false },
  ];
  const { log, params } = await frame(tl, 1.25);
  expect(log.slice(2, 5)).toEqual(['under.png', 'fg.png', 'over.png']);
  expect(params['over.png']?.dest.x).toBe(40);
  expect(params['over.png']?.alpha).toBeCloseTo(0.5);
});
