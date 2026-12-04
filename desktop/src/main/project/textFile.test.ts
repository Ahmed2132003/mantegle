import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProjectError } from './format';
import { MAX_TEXT_BYTES, writeTextFile } from './textFile';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mt-textfile-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const write = (path: unknown, text: unknown = 'x', folder: unknown = dir) =>
  writeTextFile({ folder, path, text });

describe('writeTextFile', () => {
  it('creates the folders and writes the file atomically', async () => {
    const target = join(dir, 'captions', 'sub', 'a.edit-1.srt');
    const out = await write(target, 'مرحبا\n');
    expect(out).toEqual({ path: target });
    expect(await readFile(target, 'utf8')).toBe('مرحبا\n');
    expect(await readdir(join(dir, 'captions', 'sub'))).toEqual(['a.edit-1.srt']);
  });

  it('accepts a path relative to the project folder and an upper-case extension', async () => {
    const out = await write('captions/B.SRT');
    expect(out.path).toBe(join(dir, 'captions', 'B.SRT'));
    expect(await readFile(out.path, 'utf8')).toBe('x');
  });

  const escapes: [string, () => string][] = [
    ['dot-dot inside captions', () => join(dir, 'captions', '..', 'a.srt')],
    ['relative escape', () => '../a.srt'],
    ['absolute outside', () => join(dir, '..', 'evil.srt')],
    ['sibling with the same prefix', () => join(dir, 'captions-evil', 'a.srt')],
    ['the captions folder itself', () => join(dir, 'captions')],
  ];
  it.each(escapes)('rejects %s', async (_name, make) => {
    await expect(write(make())).rejects.toBeInstanceOf(ProjectError);
    expect(await readdir(dir)).toEqual([]);
  });

  it.each(['a.txt', 'a.srt.exe', 'a'])('rejects the extension of %s', async (name) => {
    await expect(write(join(dir, 'captions', name))).rejects.toBeInstanceOf(ProjectError);
    expect(await readdir(dir)).toEqual([]);
  });

  it('rejects text over 5 MB and invalid input', async () => {
    const target = join(dir, 'captions', 'a.srt');
    const huge = 'x'.repeat(MAX_TEXT_BYTES + 1);
    await expect(write(target, huge)).rejects.toBeInstanceOf(ProjectError);
    await expect(write(target, 42)).rejects.toBeInstanceOf(ProjectError);
    await expect(write(42)).rejects.toBeInstanceOf(ProjectError);
    await expect(write(target, 'x', 'relative/folder')).rejects.toBeInstanceOf(ProjectError);
    expect(await readdir(dir)).toEqual([]);
  });

  it('leaves the old file and no temp file when the rename fails', async () => {
    const target = join(dir, 'captions', 'a.srt');
    await write(target, 'old');
    const ops = { rename: () => Promise.reject(new Error('boom')) };
    const attempt = writeTextFile({ folder: dir, path: target, text: 'new' }, ops);
    await expect(attempt).rejects.toMatchObject({ code: 'WRITE_FAILED' });
    expect(await readFile(target, 'utf8')).toBe('old');
    expect(await readdir(join(dir, 'captions'))).toEqual(['a.srt']);
  });
});
