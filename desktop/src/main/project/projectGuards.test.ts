// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import type { ProjectError } from './format';
import { ProjectService } from './service';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mtguard-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e as ProjectError).code,
  );

test('import_media_rejects_with_no_project_when_nothing_is_open', async () => {
  const s = new ProjectService({ recentFile: join(root, 'recent.json') });
  expect(await code(s.importMedia(emptyProject(), [join(root, 'a.mp4')], 'link'))).toBe(
    'NO_PROJECT',
  );
  expect(await code(s.importMedia(emptyProject(), [join(root, 'a.mp4')], 'copy'))).toBe(
    'NO_PROJECT',
  );
});

test('cleanup_cache_rejects_with_no_project_when_nothing_is_open', async () => {
  const s = new ProjectService({ recentFile: join(root, 'recent.json') });
  expect(await code(s.cleanupCache([{ source: join(root, 'a.mp4'), files: [] }]))).toBe(
    'NO_PROJECT',
  );
});
