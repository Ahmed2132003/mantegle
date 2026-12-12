// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { emptyProject } from '../../shared/ipc';
import type { ProjectData } from '../../shared/ipc';
import { ProjectError, checkMedia, parseProject, relinkMedia, serializeProject } from './format';
import { ProjectService, RecentStore, atomicWriteFile } from './service';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mtproj-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const svc = (extra: Partial<ConstructorParameters<typeof ProjectService>[0]> = {}) =>
  new ProjectService({ recentFile: join(root, 'recent.json'), ...extra });

function sample(): ProjectData {
  return {
    ...emptyProject(),
    job: {
      schema_version: 1,
      canvas: [1080, 1920],
      output: 'o.mp4',
      captions: [{ text: 'مرحبا' }],
    },
    ui: { zoom: 1.5, panels: { left: 260 } },
    media: [{ id: 'a', path: 'media/a.mp4', originalPath: join(root, 'orig', 'a.mp4') }],
  };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e as ProjectError).code,
  );

test('project_folder_creation_has_all_required_directories', async () => {
  const folder = join(root, 'p.mtproj');
  await svc().create(folder, sample());
  for (const d of ['media', 'cache', 'exports']) expect(existsSync(join(folder, d))).toBe(true);
  expect(existsSync(join(folder, 'project.json'))).toBe(true);
});

test('save_load_round_trip_is_deep_equal', async () => {
  const s = svc();
  const folder = join(root, 'p.mtproj');
  const p = sample();
  await s.create(folder, p);
  const r = await svc().open(folder);
  expect(r.project).toEqual(p);
  expect(parseProject(serializeProject(p)).project).toEqual(p);
});

test('atomic_write_success_leaves_no_temp_file', async () => {
  const file = join(root, 'x.json');
  await atomicWriteFile(file, '{"a":1}');
  expect(await readFile(file, 'utf8')).toBe('{"a":1}');
  expect((await readdir(root)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});

test('atomic_write_failure_keeps_existing_project_intact', async () => {
  const s = svc();
  const folder = join(root, 'p.mtproj');
  const p = sample();
  await s.create(folder, p);
  const failing = svc({ ops: { rename: () => Promise.reject(new Error('disk full')) } });
  await failing.open(folder);
  const changed: ProjectData = { ...p, ui: { zoom: 99 } };
  expect(await code(failing.save(changed))).toBe('WRITE_FAILED');
  const after = parseProject(await readFile(join(folder, 'project.json'), 'utf8'));
  expect(after.project).toEqual(p);
  expect((await readdir(folder)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});

test('open_removes_stale_temp_files', async () => {
  const folder = join(root, 'p.mtproj');
  await svc().create(folder, sample());
  await writeFile(join(folder, 'project.json.123.abc.tmp'), 'half');
  await svc().open(folder);
  expect((await readdir(folder)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});

test('save_as_rebases_media_references_and_switches_folder', async () => {
  const s = svc();
  const a = join(root, 'a.mtproj');
  const b = join(root, 'sub', 'b.mtproj');
  await mkdir(join(a, 'media'), { recursive: true });
  const p = sample();
  await s.create(a, { ...p, media: [{ id: 'a', path: 'media/a.mp4', originalPath: '' }] });
  await writeFile(join(a, 'media', 'a.mp4'), 'x');
  const r = await s.saveAs(
    { ...p, media: [{ id: 'a', path: 'media/a.mp4', originalPath: '' }] },
    b,
  );
  expect(r.folder).toBe(b);
  expect(s.currentFolder).toBe(b);
  expect(r.project.media[0]?.path).toBe('../../a.mtproj/media/a.mp4');
  expect(r.project.media[0]?.originalPath).toBe(join(a, 'media', 'a.mp4'));
  expect(checkMedia(r.project.media, b, existsSync)[0]?.status).toBe('ok');
});

test('recent_projects_persist_most_recent_first', async () => {
  let t = 0;
  const r = new RecentStore(join(root, 'recent.json'), { now: () => (t += 1), max: 2 });
  await r.add(join(root, 'one.mtproj'));
  await r.add(join(root, 'two.mtproj'));
  await r.add(join(root, 'one.mtproj'));
  await r.add(join(root, 'three.mtproj'));
  const names = (await new RecentStore(join(root, 'recent.json')).list()).map((e) => e.name);
  expect(names).toEqual(['three', 'one']);
});

test('missing_media_is_detected_and_relinking_resolves_it', async () => {
  const folder = join(root, 'p.mtproj');
  const s = svc();
  await s.create(folder, sample());
  const missing = s.checkMedia(sample());
  expect(missing[0]).toMatchObject({ id: 'a', status: 'missing', resolved: null });
  const replacement = join(root, 'elsewhere', 'new.mp4');
  await mkdir(join(root, 'elsewhere'), { recursive: true });
  await writeFile(replacement, 'x');
  const relinked = s.relink(sample(), 'a', replacement);
  expect(s.checkMedia(relinked)[0]).toMatchObject({ status: 'ok', resolved: replacement });
  expect(() => relinkMedia(sample().media, 'nope', replacement, folder)).toThrow(ProjectError);
});

test('duplicate_media_ids_warn_and_corrupt_files_are_rejected', () => {
  const p = sample();
  const dup = { ...p, media: [...p.media, ...p.media] };
  const r = parseProject(JSON.stringify(dup));
  expect(r.project.media).toHaveLength(1);
  expect(r.warnings).toEqual(['DUPLICATE_MEDIA:a']);
  expect(() => parseProject('{nope')).toThrow(ProjectError);
  expect(() => parseProject(JSON.stringify({ version: 1, job: 1, media: [] }))).toThrow(
    ProjectError,
  );
  expect(() => parseProject(JSON.stringify({ ...p, version: 99 }))).toThrow(/newer/);
});

test('project_format_migration_upgrades_old_version', () => {
  const old = JSON.stringify({ version: 1, job: { schema_version: 1 }, ui: {}, media: [] });
  const r = parseProject(old, { 1: (raw) => ({ ...raw, ui: { migrated: true } }) }, 2);
  expect(r.migrated).toBe(true);
  expect(r.project.version).toBe(2);
  expect(r.project.ui).toEqual({ migrated: true });
});

test('job_schema_migration_uses_the_engine_hook_and_failure_keeps_the_file', async () => {
  const folder = join(root, 'p.mtproj');
  const old: ProjectData = { ...sample(), job: { ...sample().job, schema_version: 0 } };
  await svc().create(folder, old);
  const ok = await svc({
    migrateJob: (job) => ({ ...job, schema_version: 1, migrated: true }),
  }).open(folder);
  expect(ok.migrated).toBe(true);
  expect(ok.project.job['migrated']).toBe(true);
  const pending = await svc().open(folder);
  expect(pending.warnings).toEqual(['JOB_MIGRATION_PENDING:0']);
  const before = await readFile(join(folder, 'project.json'), 'utf8');
  const bad = svc({
    migrateJob: () => {
      throw new Error('boom');
    },
  });
  expect(await code(bad.open(folder))).toBe('PROJECT_MIGRATION_FAILED');
  expect(await readFile(join(folder, 'project.json'), 'utf8')).toBe(before);
});

test('saving_a_migrated_project_backs_up_the_old_file', async () => {
  const folder = join(root, 'p.mtproj');
  const old: ProjectData = { ...sample(), job: { ...sample().job, schema_version: 0 } };
  await svc().create(folder, old);
  const s = svc({ migrateJob: (job) => ({ ...job, schema_version: 1 }) });
  const r = await s.open(folder);
  await s.save(r.project);
  const names = await readdir(folder);
  expect(names).toContain('project.v1.s0.bak.json');
  expect(
    parseProject(await readFile(join(folder, 'project.json'), 'utf8')).project.job[
      'schema_version'
    ],
  ).toBe(1);
});

test('managed clip and film LUTs survive Save As without the original files', async () => {
  const { resolveProjectLuts } = await import('../../shared/projectLuts');
  const service = svc();
  const { folder } = await service.create(join(root, 'source'), sample());
  const source = join(root, 'original.CUBE');
  await writeFile(source, 'first grade');
  const first = await service.importLut(folder, source);
  await writeFile(source, 'second grade');
  const second = await service.importLut(folder, source);
  expect(second.path).not.toBe(first.path);
  expect(first.path).toMatch(/^luts\/.+\.cube$/);
  expect(await code(service.importLut(join(root, 'different'), source))).toBe('NO_PROJECT');
  await rm(source);
  const job = {
    colour: { lut: first.path },
    timeline: { tracks: [{ clips: [{ colour: { lut: second.path } }, { colour: { lut: 'external.cube' } }] }] },
  };
  const result = await service.saveAs({ ...sample(), job }, join(root, 'copied'));
  await rm(folder, { recursive: true });
  expect((await service.open(result.folder)).project.job).toEqual(job);
  const resolved = resolveProjectLuts(result.project.job, result.folder) as typeof job;
  expect(await readFile(resolved.colour.lut, 'utf8')).toBe('first grade');
  expect(await readFile(resolved.timeline.tracks[0].clips[0].colour.lut, 'utf8')).toBe('second grade');
  expect(resolved.timeline.tracks[0].clips[1].colour.lut).toBe('external.cube');
  expect(result.project.job).toEqual(job);
});

test('a managed b-roll asset survives loss of its cache entry and is copied by Save As', async () => {
  const { resolveProjectBroll } = await import('../../shared/projectBroll');
  const service = svc();
  const { folder } = await service.create(join(root, 'source'), sample());
  await mkdir(join(folder, 'cache', 'broll'));
  const cached = join(folder, 'cache', 'broll', 'download.mp4');
  await writeFile(cached, 'footage');
  const { path } = await service.importBroll(folder, cached);
  await rm(cached);
  const job = { t4: { broll: { media: path } } };
  const result = await service.saveAs({ ...sample(), job }, join(root, 'copy'));
  await rm(folder, { recursive: true });
  const resolved = resolveProjectBroll(result.project.job, result.folder) as typeof job;
  expect(await readFile(resolved.t4.broll.media, 'utf8')).toBe('footage');
});
