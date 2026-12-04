// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import { cleanupCacheFiles, parseCleanupItems } from './cacheCleanup';
import { ProjectService } from './service';

let root = '';
let folder = '';
let cache = '';
let srcA = '';
let srcB = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mtcache-'));
  folder = join(root, 'p.mtproj');
  cache = join(folder, 'cache');
  await mkdir(cache, { recursive: true });
  await mkdir(join(root, 'src'), { recursive: true });
  srcA = join(root, 'src', 'a.mp4');
  srcB = join(root, 'src', 'b.mp4');
  await writeFile(srcA, 'AAA');
  await writeFile(srcB, 'BBB');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const put = (name: string, body = 'x') => writeFile(join(cache, name), body);
const names = async () => (await readdir(cache)).sort();

async function fill(): Promise<void> {
  await put('thumbs_a_k1.jpg');
  await put('thumbs_a_k1.json', JSON.stringify({ src: { path: srcA, size: 3 }, params: { n: 8 } }));
  await put('proxy_a_k2.mp4');
  await put('proxy_a_k2.json', JSON.stringify({ src: { path: srcA }, params: { height: 540 } }));
  await put(
    'wave_a_k3.json',
    JSON.stringify({ src: { path: srcA }, result: { src: srcA, peaks: [0.1] } }),
  );
  await put('probe_a_k4.json', JSON.stringify({ src: { path: srcA }, info: { w: 1 } }));
  await put('thumbs_b_k5.jpg');
  await put('thumbs_b_k5.json', JSON.stringify({ src: { path: srcB } }));
  await put('probe_b_k6.json', JSON.stringify({ src: { path: srcB }, info: { w: 1 } }));
  await put('notes.json', JSON.stringify({ src: srcA }));
  await put('keep_me.mp4');
}

test('cleanup_removes_the_assets_and_meta_of_one_item_and_nothing_else', async () => {
  await fill();
  const r = await cleanupCacheFiles(folder, [
    { source: srcA, files: [join(cache, 'thumbs_a_k1.jpg'), join(cache, 'proxy_a_k2.mp4')] },
  ]);
  expect(r.removed).toBe(6);
  expect(await names()).toEqual([
    'keep_me.mp4',
    'notes.json',
    'probe_b_k6.json',
    'thumbs_b_k5.jpg',
    'thumbs_b_k5.json',
  ]);
  expect(existsSync(srcA)).toBe(true);
  expect(existsSync(srcB)).toBe(true);
});

test('cleanup_never_touches_files_outside_the_cache_folder', async () => {
  await mkdir(join(cache, 'sub'), { recursive: true });
  const outside = [
    join(folder, 'proxy_evil.mp4'),
    join(root, 'proxy_outside.mp4'),
    join(cache, 'sub', 'proxy_nested.mp4'),
  ];
  for (const f of outside) await writeFile(f, 'x');
  await writeFile(join(folder, 'wave_top.json'), JSON.stringify({ src: srcA }));
  const r = await cleanupCacheFiles(folder, [
    {
      source: srcA,
      files: [join(cache, '..', 'proxy_evil.mp4'), outside[1] ?? '', outside[2] ?? '', srcA],
    },
  ]);
  expect(r.removed).toBe(0);
  for (const f of [...outside, join(folder, 'wave_top.json'), srcA])
    expect(existsSync(f)).toBe(true);
});

test('cleanup_tolerates_a_missing_cache_folder_and_missing_files', async () => {
  expect(await cleanupCacheFiles(join(root, 'nofolder'), [{ source: srcA, files: [] }])).toEqual({
    removed: 0,
  });
  const r = await cleanupCacheFiles(folder, [
    { source: srcA, files: [join(cache, 'proxy_gone_k.mp4')] },
  ]);
  expect(r).toEqual({ removed: 0 });
});

test('parse_cleanup_items_drops_malformed_renderer_input', () => {
  expect(parseCleanupItems('x')).toEqual([]);
  expect(
    parseCleanupItems([
      null,
      5,
      { source: '' },
      { source: '/a', files: ['/b', 3] },
      { source: '/c' },
    ]),
  ).toEqual([
    { source: '/a', files: ['/b'] },
    { source: '/c', files: [] },
  ]);
});

test('project_service_cleanup_cache_deletes_inside_the_open_project', async () => {
  await fill();
  const s = new ProjectService({ recentFile: join(root, 'recent.json') });
  await s.create(folder, emptyProject());
  const r = await s.cleanupCache([{ source: srcB, files: [] }]);
  expect(r.removed).toBe(3);
  expect((await names()).filter((n) => n.includes('_b_'))).toEqual([]);
  expect((await names()).filter((n) => n.includes('_a_'))).toHaveLength(6);
});
