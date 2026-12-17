// Picking a template seeds the manifest's own defaults into the job (finding 6 of the manual run): without them a new
// project never validates, so Play stays disabled and the preview shows a raw engine error.
import { readFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { parseManifest, getByPath } from './model';
import type { Obj } from './model';
import { seedDefaults } from './formStore';
import type { TemplateEntry } from './formStore';
import { disposeAll, jobOf, makeForm, ok, openProject, rpcWith } from './testkit';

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

/** A manifest shaped like the engine's: job-scope groups, a template-scope group, a list-item field and null defaults. */
const MANIFEST = {
  template_id: 2,
  groups: [
    {
      id: 'canvas',
      scope: 'job',
      fields: [
        { path: 'canvas', type: 'list', default: [1080, 1920], min: 2, max: 2 },
        { path: 'output', type: 'text', default: '' },
        { path: 'video', type: 'media', default: '' },
      ],
    },
    {
      id: 'background',
      scope: 'job',
      fields: [
        { path: 'background.type', type: 'enum', default: 'tech', options: ['tech', 'color'] },
        { path: 'background.divider_pct', type: 'number', default: 79 },
        { path: 'background.path', type: 'media', default: '' },
      ],
    },
    {
      id: 'box',
      scope: 'job',
      fields: [
        { path: 'video_box.x', type: 'number', default: 238 },
        { path: 'cards', type: 'list', default: [] },
      ],
    },
    { id: 'srt', scope: 'job', fields: [{ path: 'captions[].srt', type: 'media', default: '' }] },
    {
      id: 'identity',
      scope: 'template',
      fields: [
        { path: 'accent', type: 'color', default: '#19d3ff' },
        { path: 'panel', type: 'text', default: null },
      ],
    },
  ],
};
const withManifest = (manifest: unknown) => rpcWith({ get_manifest: () => ok(manifest) });

test('picking_a_template_seeds_every_default_the_job_lacks_in_one_undoable_command', async () => {
  const project = await openProject();
  const form = makeForm(project, withManifest(MANIFEST).rpc);
  expect(await form.getState().selectTemplate(entry(2))).toBe(true);
  expect(jobOf(project)).toEqual({
    schema_version: 1,
    template_id: 2,
    canvas: [1080, 1920],
    output: '',
    video: '',
    background: { type: 'tech', divider_pct: 79, path: '' },
    video_box: { x: 238 },
    cards: [],
    t2: { accent: '#19d3ff' },
  });
  project.getState().undo(); // the template pick and its defaults are ONE command
  expect(jobOf(project)).toEqual({ schema_version: 1 });
});

test('seeding_keeps_values_the_job_already_sets_and_fills_the_rest', async () => {
  const project = await openProject({
    schema_version: 1,
    canvas: [720, 1280],
    background: { type: 'color', value: '#000000' },
    video_box: { x: 5 },
  });
  const form = makeForm(project, withManifest(MANIFEST).rpc);
  await form.getState().selectTemplate(entry(2));
  expect(jobOf(project)).toMatchObject({
    canvas: [720, 1280], // his own canvas wins
    background: { type: 'color', value: '#000000', divider_pct: 79, path: '' }, // kept type, missing keys seeded
    video_box: { x: 5 }, // a value already set is never replaced
  });
  expect(getByPath(jobOf(project), 'video_box.y')).toBeUndefined();
});

test('a_saved_style_keeps_its_own_values_and_the_defaults_only_fill_the_gaps', async () => {
  const project = await openProject({ schema_version: 1, video: '/keep.mp4' });
  const { rpc } = rpcWith({
    get_saved_template: () =>
      ok({
        template: { template_id: 2, canvas: [1920, 1080], t2: { accent: '#fff' } },
        manifest: MANIFEST,
        issues: [],
      }),
  });
  const form = makeForm(project, rpc);
  await form.getState().selectTemplate(entry(2, { saved: true, path: '/t/s.json' }));
  const job = jobOf(project);
  expect(job['canvas']).toEqual([1920, 1080]); // the style's canvas, not the manifest default
  expect(job['t2']).toEqual({ accent: '#fff' });
  expect(job['video']).toBe('/keep.mp4');
  expect(job['background']).toEqual({ type: 'tech', divider_pct: 79, path: '' });
});

test('list_item_fields_and_null_defaults_are_not_seeded', async () => {
  const job: Obj = {};
  seedDefaults(job, parseManifest(MANIFEST) as NonNullable<ReturnType<typeof parseManifest>>);
  expect(job).not.toHaveProperty('captions'); // "captions[].srt" belongs to the list module, not to the job
  expect(getByPath(job, 't2.panel')).toBeUndefined(); // null means unset in a manifest
});

test('a_seeded_value_stays_editable_and_the_manifest_default_is_not_aliased', async () => {
  const manifest = clone(MANIFEST);
  const project = await openProject();
  const form = makeForm(project, withManifest(manifest).rpc);
  await form.getState().selectTemplate(entry(2));
  form.getState().setValue('canvas[0]', 720); // a seeded array the job shared with the manifest would be frozen here
  expect((jobOf(project)['canvas'] as number[])[0]).toBe(720);
  expect(manifest.groups[0]?.fields[0]?.default).toEqual([1080, 1920]);
});

test('the_real_template_1_manifest_seeds_a_job_that_the_engine_accepts', async () => {
  // The engine rejects a job without canvas/output and export_timeline without background: the keys the run reported.
  const raw: unknown = JSON.parse(
    readFileSync(new URL('../../../../manifests/t1.json', import.meta.url), 'utf8'),
  );
  const project = await openProject();
  const form = makeForm(project, withManifest(raw).rpc);
  expect(await form.getState().selectTemplate(entry(1))).toBe(true);
  const job = jobOf(project);
  expect(job['template_id']).toBeUndefined(); // Template 1 jobs carry no template_id
  expect(job['canvas']).toEqual([1080, 1920]);
  expect(job['output']).toBe('');
  expect(job['background']).toMatchObject({ type: 'tech', value: '#101820' });
  expect(job['video_box']).toMatchObject({ x: 238, y: 335, w: 604, h: 928, mode: 'fill' });
  for (const key of ['video', 'cards', 'texts', 'elements', 'layers', 'video_layers']) {
    expect(job).toHaveProperty(key);
  }
});
