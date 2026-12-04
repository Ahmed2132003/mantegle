// @vitest-environment node
// Pixel parity of renderFrame + the Canvas 2D backend against stills from mt.render.render_still.
// Fixture: desktop/test-fixtures/p18a/ (regenerate only with tools/mt_make_p18a_fixture.py).
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Image } from '@napi-rs/canvas';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { SpriteCache, createCanvas2DBackend, preloadTimeline, renderFrame } from './compositor';
import type { Canvas2DLike, Timeline, VideoBox } from './compositor';

// Tolerance. PIL (BICUBIC resize/rotate, integer alpha LUT) and Skia resample and round
// differently, mostly on the antialiased edges of scaled or rotated text.
/** A pixel is "different" when any channel differs by more than this (0..255). */
const CHANNEL_THRESHOLD = 24;
/** Largest allowed fraction of different pixels (1% of 320x240 = 768 pixels). */
const MAX_DIFFERENT_FRACTION = 0.01;
/** Largest allowed mean absolute error over all RGBA channels. */
const MAX_MEAN_ERROR = 1.5;

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../test-fixtures/p18a');

function fixturePath(name: string): string {
  const path = join(DIR, name);
  if (!existsSync(path)) {
    throw new Error(`missing P18A fixture file ${path}; run: python tools/mt_make_p18a_fixture.py`);
  }
  return path;
}

type Fixture = Timeline & { _fixture: { times: number[]; golden: string[] } };
const timeline = JSON.parse(readFileSync(fixturePath('timeline.json'), 'utf8')) as Fixture;
const { times, golden } = timeline._fixture;
const { w: W, h: H } = timeline.canvas;
const cases = times.map((t, i) => ({ t, file: golden[i] ?? `<no golden for t=${t}>` }));

const load = (name: string) => loadImage(readFileSync(fixturePath(name)));

async function render(source: Timeline, t: number, items = true) {
  const cache = new SpriteCache<Image>(load);
  await preloadTimeline(cache, source);
  const canvas = createCanvas(W, H);
  const context = canvas.getContext('2d');
  const backend = createCanvas2DBackend(context as unknown as Canvas2DLike<Image>);
  const result = renderFrame(backend, source, t, {
    sprites: cache,
    video: { box: source.video_box as VideoBox },
    layers: { items },
  });
  return { result, data: context.getImageData(0, 0, W, H).data };
}

async function goldenPixels(file: string) {
  const image = await load(file);
  expect([image.width, image.height]).toEqual([W, H]);
  const context = createCanvas(W, H).getContext('2d');
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, W, H).data;
}

function compare(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  expect(a.length).toBe(b.length);
  let max = 0;
  let sum = 0;
  let different = 0;
  for (let i = 0; i < a.length; i += 4) {
    let worst = 0;
    for (let k = 0; k < 4; k += 1) {
      const d = Math.abs(a[i + k]! - b[i + k]!);
      sum += d;
      if (d > worst) worst = d;
    }
    if (worst > max) max = worst;
    if (worst > CHANNEL_THRESHOLD) different += 1;
  }
  return { max, mean: sum / a.length, fraction: different / (a.length / 4) };
}

test('fixture_lists_one_golden_per_time', () => {
  expect(times.length).toBeGreaterThan(0);
  expect(golden.length).toBe(times.length);
});

test.each(cases)('pixel_parity_at_t_$t', async ({ t, file }) => {
  const { result, data } = await render(timeline, t);
  expect(result.missing).toEqual([]);
  expect(result.engineStillItems).toEqual([]);
  const m = compare(data, await goldenPixels(file));
  console.info(`parity t=${t}: max=${m.max} mean=${m.mean.toFixed(4)} fraction=${m.fraction}`);
  expect(m.fraction).toBeLessThanOrEqual(MAX_DIFFERENT_FRACTION);
  expect(m.mean).toBeLessThanOrEqual(MAX_MEAN_ERROR);
});

test('tolerance_rejects_a_frame_without_items', async () => {
  const { data } = await render(timeline, 1.7, false);
  const m = compare(data, await goldenPixels(golden[times.indexOf(1.7)]!));
  expect(m.fraction > MAX_DIFFERENT_FRACTION || m.mean > MAX_MEAN_ERROR).toBe(true);
});

// At t=1.0 the second caption group starts with fade progress 0, so 1.7 proves it visibly.
test.each([
  { t: 0.35, prefix: 'it008' },
  { t: 1.7, prefix: 'it009' },
])('baked_caption_item_improves_parity_at_t_$t', async ({ t, prefix }) => {
  const expected = await goldenPixels(golden[times.indexOf(t)]!);
  const full = await render(timeline, t);
  expect(full.result.drawnItems.some((id) => id.startsWith(prefix))).toBe(true);
  const without = await render(
    { ...timeline, items: timeline.items.filter((i) => !i.id.startsWith(prefix)) },
    t,
  );
  expect(compare(full.data, expected).mean).toBeLessThan(compare(without.data, expected).mean);
});
