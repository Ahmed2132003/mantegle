import { afterEach, expect, test, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { emptyProject } from '../../shared/ipc';
import type { MantegleApi, MantegleProjectApi, MediaEntry } from '../../shared/ipc';
import { createProjectStore, selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import { createFormStore, toTemplateEntries } from './formStore';
import type { TemplateEntry } from './formStore';
import type { Obj } from './model';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((d) => d());
  vi.useRealTimers();
});

type Handler = (params: unknown) => unknown;
function rpcWith(handlers: Record<string, Handler>) {
  const calls: { method: string; params: unknown }[] = [];
  const rpc = {
    invoke: async (method: string, params?: unknown) => {
      calls.push({ method, params });
      const h = handlers[method];
      return h ? h(params) : { ok: false, error: { code: 'NOPE', message: method } };
    },
  } as unknown as MantegleApi['rpc'];
  return { rpc, calls };
}

async function openProject(job: Obj = { schema_version: 1 }, media: MediaEntry[] = []) {
  const api = {
    invoke: async (m: string) =>
      m === 'create'
        ? {
            ok: true,
            result: {
              folder: '/p.mtproj',
              project: { ...emptyProject(), job, media },
              media: [],
              warnings: [],
              migrated: false,
            },
          }
        : { ok: true, result: [] },
  } as unknown as MantegleProjectApi;
  const project = createProjectStore({ api: () => api, autosaveMs: 3_600_000 });
  disposers.push(() => project.getState().dispose());
  await project.getState().newProject('/p.mtproj');
  return project;
}
const jobOf = (p: StoreApi<ProjectState>): Obj => selectProject(p.getState())?.job ?? {};

function makeForm(project: StoreApi<ProjectState>, rpc?: MantegleApi['rpc']) {
  const form = createFormStore({ project, rpc: () => rpc, debounceMs: 300 });
  disposers.push(() => form.getState().dispose());
  return form;
}

const ok = (result: unknown) => ({ ok: true, result });
const entry = (id: number, extra: Partial<TemplateEntry> = {}): TemplateEntry => ({
  id,
  name: `T${id}`,
  desc: '',
  comingSoon: false,
  saved: false,
  ...extra,
});
const MANIFEST = { template_id: 2, groups: [{ id: 'g', scope: 'job', fields: [{ path: 'video', type: 'media' }] }] };

test('rapid_edits_produce_one_validation_request_with_the_latest_job', async () => {
  vi.useFakeTimers();
  const project = await openProject();
  const { rpc, calls } = rpcWith({ validate: () => ok({ valid: true, issues: [] }) });
  const form = makeForm(project, rpc);
  for (const x of [1, 2, 3]) form.getState().setValue('video_box.x', x);
  await vi.advanceTimersByTimeAsync(299);
  expect(calls).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2);
  expect(calls.filter((c) => c.method === 'validate')).toHaveLength(1);
  expect(calls[0]?.params).toMatchObject({ job: { video_box: { x: 3 } } });
});

test('an_older_validation_response_cannot_replace_a_newer_one', async () => {
  const project = await openProject();
  const gates: Array<(v: unknown) => void> = [];
  const { rpc } = rpcWith({
    validate: () =>
      new Promise((res) => {
        gates.push(res);
      }),
  });
  const form = makeForm(project, rpc);
  const first = form.getState().validateNow();
  const second = form.getState().validateNow();
  gates[1]?.(ok({ valid: false, issues: [{ path: 'video_box.w', code: 'X', message: 'new' }] }));
  await second;
  gates[0]?.(ok({ valid: true, issues: [] }));
  await first;
  expect(form.getState().issues.map((i) => i.message)).toEqual(['new']);
  expect(form.getState().validating).toBe(false);
});

test('a_failed_validation_keeps_the_last_known_issues_and_reports_the_error', async () => {
  const project = await openProject();
  let n = 0;
  const { rpc } = rpcWith({
    validate: () =>
      n++ === 0
        ? ok({ valid: false, issues: [{ path: 'x', code: 'C', message: 'm', severity: 'error' }] })
        : { ok: false, error: { code: 'TIMEOUT', message: 'slow' } },
  });
  const form = makeForm(project, rpc);
  await form.getState().validateNow();
  await form.getState().validateNow();
  expect(form.getState().issues).toHaveLength(1);
  expect(form.getState().validationError?.code).toBe('TIMEOUT');
});

test('form_edits_are_undoable_commands_rapid_edits_merge_and_nested_paths_land_correctly', async () => {
  const project = await openProject({ schema_version: 1, video_box: { x: 5 } });
  const form = makeForm(project);
  form.getState().setValue('video_box.x', 6);
  form.getState().setValue('video_box.x', 7);
  form.getState().setValue('t2.about_on', false);
  expect(jobOf(project)).toMatchObject({ video_box: { x: 7 }, t2: { about_on: false } });
  project.getState().undo(); // t2.about_on
  expect(jobOf(project)['t2']).toBeUndefined();
  project.getState().undo(); // both x edits merged into one command
  expect(jobOf(project)['video_box']).toEqual({ x: 5 });
  project.getState().redo();
  expect(jobOf(project)['video_box']).toEqual({ x: 7 });
});

test('undo_triggers_a_fresh_debounced_validation', async () => {
  vi.useFakeTimers();
  const project = await openProject();
  const { rpc, calls } = rpcWith({ validate: () => ok({ valid: true, issues: [] }) });
  const form = makeForm(project, rpc);
  form.getState().setValue('a', 1);
  await vi.advanceTimersByTimeAsync(300);
  project.getState().undo();
  await vi.advanceTimersByTimeAsync(300);
  expect(calls.filter((c) => c.method === 'validate')).toHaveLength(2);
});

test('loadTemplates_lists_built_ins_with_saved_styles_and_keeps_the_list_when_a_reload_fails', async () => {
  const project = await openProject();
  let failing = false;
  const { rpc, calls } = rpcWith({
    list_templates: () =>
      failing
        ? { ok: false, error: { code: 'BOOM', message: 'x' } }
        : ok({
            templates: [
              { id: 1, name: 'Tech HUD', desc: 'Neon', coming_soon: false },
              { id: 2, name: 'my-style', desc: '', saved: true, path: '/t/my-style.json', status: 'ok' },
              'junk',
              { name: 'no id' },
            ],
          }),
  });
  const form = makeForm(project, rpc);
  await form.getState().loadTemplates();
  expect(calls[0]).toEqual({ method: 'list_templates', params: { include_saved: true } });
  expect(form.getState().templates.map((t) => [t.name, t.saved])).toEqual([
    ['Tech HUD', false],
    ['my-style', true],
  ]);
  failing = true;
  await form.getState().loadTemplates();
  expect(form.getState().templatesError?.code).toBe('BOOM');
  expect(form.getState().templates).toHaveLength(2);
  expect(toTemplateEntries([{ id: 3 }])[0]).toMatchObject({ id: 3, name: 'Template 3', desc: '' });
});

test('selectTemplate_loads_the_manifest_sets_template_id_undoably_and_remaps_issues', async () => {
  const project = await openProject();
  const { rpc } = rpcWith({
    get_manifest: () => ok(MANIFEST),
    validate: () => ok({ valid: false, issues: [{ path: 'video', code: 'X', message: 'm' }] }),
  });
  const form = makeForm(project, rpc);
  await form.getState().validateNow(); // issues arrive before any manifest: unmapped
  expect(form.getState().mapped.unmapped).toHaveLength(1);
  expect(await form.getState().selectTemplate(entry(2))).toBe(true);
  expect(jobOf(project)['template_id']).toBe(2);
  expect(form.getState().manifest?.templateId).toBe(2);
  expect(form.getState().mapped.byField['video']).toHaveLength(1);
  project.getState().undo();
  expect(jobOf(project)['template_id']).toBeUndefined();
});

test('an_unsupported_template_leaves_the_configuration_untouched', async () => {
  const project = await openProject({ schema_version: 1, template_id: 2 });
  const { rpc } = rpcWith({
    get_manifest: () => ({ ok: false, error: { code: 'MANIFEST_UNKNOWN_TEMPLATE', message: 'none' } }),
  });
  const form = makeForm(project, rpc);
  expect(await form.getState().selectTemplate(entry(4))).toBe(false);
  expect(form.getState().manifestError?.code).toBe('MANIFEST_UNKNOWN_TEMPLATE');
  expect(form.getState().manifest).toBeNull();
  expect(jobOf(project)['template_id']).toBe(2);
  expect(await form.getState().selectTemplate(entry(3, { comingSoon: true }))).toBe(false);
});

test('selecting_template_1_removes_template_id_and_a_saved_style_opens_its_base_template', async () => {
  const project = await openProject({ schema_version: 1, template_id: 2 });
  const { rpc, calls } = rpcWith({
    get_manifest: () => ok(MANIFEST),
    get_saved_template: () => ok({ template: {}, manifest: MANIFEST, issues: [] }),
  });
  const form = makeForm(project, rpc);
  await form.getState().selectTemplate(entry(1));
  expect(jobOf(project)['template_id']).toBeUndefined();
  await form.getState().selectTemplate(entry(2, { saved: true, path: '/t/s.json' }));
  expect(calls[1]).toEqual({ method: 'get_saved_template', params: { path: '/t/s.json' } });
  expect(jobOf(project)['template_id']).toBe(2);
});
