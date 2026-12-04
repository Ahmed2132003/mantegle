// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import { importMediaFiles, mediaIdFor } from './mediaImport';

let root = '';
let folder = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mtimport-'));
  folder = join(root, 'p.mtproj');
  await mkdir(join(root, 'src', 'x'), { recursive: true });
  await mkdir(folder, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('link_mode_references_the_original_with_a_posix_relative_path_and_leaves_it_untouched', async () => {
  const src = join(root, 'src', 'a.mp4');
  await writeFile(src, 'AAA');
  const r = await importMediaFiles(emptyProject(), folder, [src], 'link');
  expect(r.imported).toEqual([mediaIdFor(src)]);
  expect(r.project.media[0]).toEqual({
    id: mediaIdFor(src),
    path: '../src/a.mp4',
    originalPath: src,
  });
  expect(await readFile(src, 'utf8')).toBe('AAA');
});

test('copy_mode_writes_under_project_media_and_never_overwrites_same_named_files', async () => {
  const a = join(root, 'src', 'a.mp4');
  const b = join(root, 'src', 'x', 'a.mp4');
  await writeFile(a, 'one');
  await writeFile(b, 'two');
  const r = await importMediaFiles(emptyProject(), folder, [a, b], 'copy');
  expect(r.project.media.map((e) => e.path)).toEqual(['media/a.mp4', 'media/a-1.mp4']);
  expect(await readFile(join(folder, 'media', 'a.mp4'), 'utf8')).toBe('one');
  expect(await readFile(join(folder, 'media', 'a-1.mp4'), 'utf8')).toBe('two');
  expect(r.project.media[0]?.originalPath).toBe(join(folder, 'media', 'a.mp4'));
});

test('duplicates_missing_files_and_directories_are_reported_not_thrown', async () => {
  const a = join(root, 'src', 'a.mp4');
  await writeFile(a, 'one');
  const first = await importMediaFiles(emptyProject(), folder, [a], 'link');
  const r = await importMediaFiles(
    first.project,
    folder,
    [a, join(root, 'nope.mp4'), join(root, 'src')],
    'link',
  );
  expect(r.imported).toEqual([]);
  expect(r.skipped.map((s) => s.code)).toEqual(['DUPLICATE', 'NOT_FOUND', 'NOT_A_FILE']);
  expect(r.skipped[0]?.id).toBe(mediaIdFor(a));
  expect(r.project.media).toHaveLength(1);
});
