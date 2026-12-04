// @vitest-environment node
import { mkdtemp, readFile, rm, utimes, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import type { ProjectData } from '../../shared/ipc';
import { ProjectError } from './format';
import { ProjectService } from './service';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mtrec-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const svc = () => new ProjectService({ recentFile: join(root, 'recent.json') });
const edited = (zoom: number): ProjectData => ({ ...emptyProject(), ui: { zoom } });
const snapFile = (folder: string) => join(folder, 'recovery', 'autosave.json');
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e as ProjectError).code,
  );

async function makeProject(): Promise<string> {
  const folder = join(root, 'p.mtproj');
  await svc().create(folder, edited(1));
  return folder;
}

test('crash_between_edit_and_save_offers_the_snapshot_and_keeps_project_json', async () => {
  const folder = await makeProject();
  const before = await readFile(join(folder, 'project.json'), 'utf8');
  const s1 = svc();
  await s1.open(folder);
  await s1.writeRecovery(edited(7)); // the app "crashes" here: no save
  const r = await svc().open(folder);
  expect(r.warnings).toContain('RECOVERY_AVAILABLE');
  expect(r.recovery?.project.ui['zoom']).toBe(7);
  expect(r.project.ui['zoom']).toBe(1); // the saved project is what open returns
  expect(await readFile(join(folder, 'project.json'), 'utf8')).toBe(before);
});

test('applying_the_snapshot_saves_it_and_removes_the_file', async () => {
  const folder = await makeProject();
  const s = svc();
  await s.open(folder);
  await s.writeRecovery(edited(9));
  const reopened = svc();
  await reopened.open(folder);
  const applied = await reopened.applyRecovery();
  expect(applied.project.ui['zoom']).toBe(9);
  expect(existsSync(snapFile(folder))).toBe(false);
  const again = await svc().open(folder);
  expect(again.project.ui['zoom']).toBe(9);
  expect(again.recovery).toBeUndefined();
});

test('a_normal_save_removes_the_snapshot', async () => {
  const folder = await makeProject();
  const s = svc();
  await s.open(folder);
  await s.writeRecovery(edited(3));
  expect(existsSync(snapFile(folder))).toBe(true);
  await s.save(edited(3));
  expect(existsSync(snapFile(folder))).toBe(false);
  expect((await svc().open(folder)).recovery).toBeUndefined();
});

test('a_snapshot_older_than_project_json_is_ignored_and_removed', async () => {
  const folder = await makeProject();
  const s = svc();
  await s.open(folder);
  await s.writeRecovery(edited(5));
  const old = new Date(Date.now() - 3_600_000);
  await utimes(snapFile(folder), old, old);
  const r = await svc().open(folder);
  expect(r.recovery).toBeUndefined();
  expect(r.warnings).not.toContain('RECOVERY_AVAILABLE');
  expect(existsSync(snapFile(folder))).toBe(false);
});

test('a_corrupt_snapshot_is_ignored_with_a_warning', async () => {
  const folder = await makeProject();
  await mkdir(join(folder, 'recovery'), { recursive: true });
  await writeFile(snapFile(folder), '{ not json', 'utf8');
  const future = new Date(Date.now() + 60_000);
  await utimes(snapFile(folder), future, future);
  const r = await svc().open(folder);
  expect(r.recovery).toBeUndefined();
  expect(r.warnings).toContain('RECOVERY_CORRUPT');
  expect(r.project.ui['zoom']).toBe(1);
});

test('discard_removes_the_snapshot_and_reports_whether_one_existed', async () => {
  const folder = await makeProject();
  const s = svc();
  await s.open(folder);
  await s.writeRecovery(edited(4));
  expect(await s.discardRecovery()).toEqual({ discarded: true });
  expect(existsSync(snapFile(folder))).toBe(false);
  expect(await s.discardRecovery()).toEqual({ discarded: false });
});

test('recovery_methods_need_an_open_project_and_apply_needs_a_snapshot', async () => {
  const s = svc();
  expect(await code(s.writeRecovery(edited(1)))).toBe('NO_PROJECT');
  expect(await code(s.applyRecovery())).toBe('NO_PROJECT');
  expect(await code(s.discardRecovery())).toBe('NO_PROJECT');
  const folder = await makeProject();
  await s.open(folder);
  expect(await code(s.applyRecovery())).toBe('NO_RECOVERY');
});
