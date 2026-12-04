import { afterEach, expect, test } from 'vitest';
import { createProjectStore } from '../store/projectStore';
import { applyStyle, styleFromJob, toFontEntries } from './formStore';
import type { TemplateEntry } from './formStore';
import type { Obj } from './model';
import { disposeAll, jobOf, makeForm, ok, openProject, rpcErr, rpcWith } from './testkit';

afterEach(disposeAll);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const entry = (id: number, extra: Partial<TemplateEntry> = {}): TemplateEntry => ({
  id,
  name: `T${id}`,
  desc: '',
  comingSoon: false,
  saved: false,
  ...extra,
});
const saved = (id: number) => entry(id, { saved: true, path: '/t/s.json' });

const MANIFEST = {
  template_id: 2,
  key: 'saved',
  groups: [
    {
      id: 'saved_base',
      scope: 'job',
      fields: [
        { path: 'canvas', type: 'list', default: [720, 1280], min: 2, max: 2 },
        { path: 'background', type: 'text', default: null, advanced: 'raw-json' },
      ],
    },
    { id: 'saved_ns', scope: 'job', fields: [{ path: 't2', type: 'text', default: null, advanced: 'raw-json' }] },
  ],
};
const STYLE = {
  template_id: 2,
  canvas: [720, 1280],
  video_box: { x: 1, y: 2, w: 3, h: 4, mode: 'fit' },
  background: { type: 'color' },
  layers: [{ kind: 'x' }],
  t2: { accent: '#fff' },
  extra: 'ignored',
};
const BEFORE: Obj = { schema_version: 1, canvas: [1080, 1920], t2: { old: true }, video: '/keep.mp4' };
const withStyle = (template: unknown) =>
  rpcWith({ get_saved_template: () => ok({ template, manifest: MANIFEST, issues: [] }) });

test('saved_style_loading_populates_the_job_from_the_style_in_one_undoable_command', async () => {
  const project = await openProject(clone(BEFORE));
  const { rpc, calls } = withStyle(STYLE);
  const form = makeForm(project, rpc);
  expect(await form.getState().selectTemplate(saved(2))).toBe(true);
  expect(calls[0]).toEqual({ method: 'get_saved_template', params: { path: '/t/s.json' } });
  expect(form.getState().manifest?.groups.map((g) => g.id)).toEqual(['saved_base', 'saved_ns']);
  expect(jobOf(project)).toEqual({
    schema_version: 1,
    template_id: 2,
    canvas: [720, 1280],
    video_box: STYLE.video_box,
    background: { type: 'color' },
    layers: [{ kind: 'x' }],
    t2: { accent: '#fff' },
    video: '/keep.mp4',
  });
  project.getState().undo(); // the whole style load is ONE command
  expect(jobOf(project)).toEqual(BEFORE);
});

test('saved_style_loading_skips_values_with_the_wrong_shape', async () => {
  const project = await openProject(clone(BEFORE));
  const form = makeForm(project, withStyle({ canvas: 'bad', video_box: null, background: [], layers: {}, t2: 'x' }).rpc);
  await form.getState().selectTemplate(saved(2));
  expect(jobOf(project)).toEqual({ ...BEFORE, template_id: 2 });
});

test('a_custom_style_sets_template_id_4_and_copies_no_namespace', async () => {
  const project = await openProject(clone(BEFORE));
  const form = makeForm(project, withStyle({ canvas: [1, 2], t2: { a: 1 } }).rpc);
  await form.getState().selectTemplate(saved(4));
  expect(jobOf(project)).toMatchObject({ template_id: 4, canvas: [1, 2], t2: { old: true } });
});

test('a_failed_style_load_leaves_the_job_untouched_and_reports_the_error', async () => {
  const project = await openProject(clone(BEFORE));
  const { rpc } = rpcWith({ get_saved_template: () => rpcErr('TEMPLATE_NOT_FOUND') });
  const form = makeForm(project, rpc);
  expect(await form.getState().selectTemplate(saved(2))).toBe(false);
  expect(form.getState().manifestError?.code).toBe('TEMPLATE_NOT_FOUND');
  expect(jobOf(project)).toEqual(BEFORE);
});

test('saved_style_saving_sends_the_style_of_the_current_job_then_reloads_the_gallery', async () => {
  const job = { schema_version: 1, template_id: 3, canvas: [1080, 1920], video_box: { x: 1 }, t3: { accent: '#F56D1F' }, t2: { no: 1 }, video: '/x.mp4' };
  const project = await openProject(clone(job));
  const { rpc, calls } = rpcWith({
    save_template: () => ok({ path: '/t/Neon.json', status: 'ok', issues: [] }),
    list_templates: () =>
      ok({
        templates: [
          { id: 1, name: 'T1', desc: '' },
          { id: 3, name: 'Neon', desc: '', saved: true, path: '/t/Neon.json', status: 'ok' },
        ],
      }),
  });
  const form = makeForm(project, rpc);
  expect(await form.getState().saveCurrentAsStyle('  Neon  ')).toEqual({ ok: true, path: '/t/Neon.json' });
  expect(calls.map((c) => c.method)).toEqual(['save_template', 'list_templates']);
  expect(calls[0]?.params).toEqual({
    name: 'Neon',
    template: { template_id: 3, canvas: [1080, 1920], video_box: { x: 1 }, t3: { accent: '#F56D1F' }, t3_style: true },
  });
  expect(form.getState().templates.map((t) => [t.name, t.saved])).toEqual([['T1', false], ['Neon', true]]);
  expect(form.getState().savingStyle).toBe(false);
  expect(form.getState().styleError).toBeNull();
});

test('TEMPLATE_EXISTS_is_surfaced_and_overwrite_true_retries', async () => {
  const project = await openProject(clone(BEFORE));
  let n = 0;
  const { rpc, calls } = rpcWith({
    save_template: () => (n++ === 0 ? rpcErr('TEMPLATE_EXISTS', 'exists') : ok({ path: '/t/A.json', status: 'ok', issues: [] })),
    list_templates: () => ok({ templates: [] }),
  });
  const form = makeForm(project, rpc);
  const first = await form.getState().saveCurrentAsStyle('A');
  expect(first).toMatchObject({ ok: false, error: { code: 'TEMPLATE_EXISTS' } });
  expect(form.getState().styleError?.code).toBe('TEMPLATE_EXISTS');
  expect(calls.some((c) => c.method === 'list_templates')).toBe(false);
  expect(await form.getState().saveCurrentAsStyle('A', true)).toMatchObject({ ok: true });
  expect(calls[1]?.params).toMatchObject({ name: 'A', overwrite: true });
  expect(form.getState().styleError).toBeNull();
  expect(calls.some((c) => c.method === 'list_templates')).toBe(true);
});

test('saving_rejects_an_empty_name_and_a_missing_project_without_calling_the_engine', async () => {
  const project = await openProject(clone(BEFORE));
  const { rpc, calls } = rpcWith({});
  const form = makeForm(project, rpc);
  expect(await form.getState().saveCurrentAsStyle('   ')).toMatchObject({ ok: false, error: { code: 'NAME_REQUIRED' } });
  const closed = makeForm(createProjectStore({ api: () => undefined }), rpc);
  expect(await closed.getState().saveCurrentAsStyle('A')).toMatchObject({ ok: false, error: { code: 'NO_PROJECT' } });
  expect(calls).toEqual([]);
});

test('a_failed_save_does_not_reload_and_a_second_save_while_busy_is_refused', async () => {
  const project = await openProject(clone(BEFORE));
  let release: (v: unknown) => void = () => undefined;
  const { rpc, calls } = rpcWith({
    save_template: () => new Promise((res) => (release = res)),
    list_templates: () => ok({ templates: [] }),
  });
  const form = makeForm(project, rpc);
  const first = form.getState().saveCurrentAsStyle('A');
  expect(await form.getState().saveCurrentAsStyle('B')).toMatchObject({ ok: false, error: { code: 'BUSY' } });
  release(rpcErr('TEMPLATE_WRITE_FAILED', 'disk full'));
  expect(await first).toMatchObject({ ok: false, error: { code: 'TEMPLATE_WRITE_FAILED' } });
  expect(form.getState().savingStyle).toBe(false);
  expect(calls.map((c) => c.method)).toEqual(['save_template']);
});

test('styleFromJob_and_applyStyle_only_move_the_shared_keys_in_the_right_shape', () => {
  expect(styleFromJob({ schema_version: 1, canvas: [1, 2], video: '/a' })).toEqual({ canvas: [1, 2] });
  expect(styleFromJob({ template_id: 2, t2: { a: 1 }, t3: { b: 1 }, layers: 'x' })).toEqual({ template_id: 2, t2: { a: 1 } });
  expect(styleFromJob({ template_id: 5, t4: { a: 1 } })).toEqual({ template_id: 5, t4: { a: 1 } });
  const job: Obj = { t2: { keep: 1 } };
  applyStyle(job, 3, { t3: { a: 1 }, t2: { b: 2 }, canvas: [1, 2] });
  expect(job).toEqual({ t2: { keep: 1 }, t3: { a: 1 }, canvas: [1, 2] });
});

test('fonts_load_lazily_once_per_store_and_a_failure_can_be_retried', async () => {
  const project = await openProject(clone(BEFORE));
  let failing = true;
  const { rpc, calls } = rpcWith({
    list_fonts: () =>
      failing
        ? rpcErr('BOOM')
        : ok({ fonts: [{ name: 'Cairo', file: 'Cairo.ttf', path: '/f/Cairo.ttf' }, '/f/Noto.otf', {}] }),
  });
  const form = makeForm(project, rpc);
  expect(form.getState().fonts).toBeNull();
  await form.getState().loadFonts();
  expect(form.getState().fonts).toBeNull();
  expect(form.getState().fontsError?.code).toBe('BOOM');
  failing = false;
  await Promise.all([form.getState().loadFonts(), form.getState().loadFonts()]);
  await form.getState().loadFonts();
  expect(calls.filter((c) => c.method === 'list_fonts')).toHaveLength(2); // the failed try + one shared success
  expect(form.getState().fonts).toEqual([
    { name: 'Cairo', file: 'Cairo.ttf', path: '/f/Cairo.ttf' },
    { name: 'Noto', file: 'Noto.otf', path: '/f/Noto.otf' },
  ]);
  expect(form.getState().fontsError).toBeNull();
  expect(toFontEntries([null, 5, { path: '' }])).toEqual([]);
});
