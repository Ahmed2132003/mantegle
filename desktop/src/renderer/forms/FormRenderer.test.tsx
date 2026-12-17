// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import '../src/i18n';
import { setLanguage } from '../src/i18n';
import { emptyProject } from '../../shared/ipc';
import type { MantegleApi, MantegleProjectApi, MediaEntry } from '../../shared/ipc';
import type { MediaBinState } from '../store/mediaStore';
import { createProjectStore, selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import { FormRenderer } from './FormRenderer';
import { createFormStore } from './formStore';
import type { Obj } from './model';

const disposers: (() => void)[] = [];
afterEach(async () => {
  cleanup();
  disposers.splice(0).forEach((d) => d());
  await setLanguage('en');
});

const MEDIA: MediaEntry[] = ['a', 'b', 'c'].map((id) => ({
  id,
  path: `media/${id}.mp4`,
  originalPath: `/m/${id}.mp4`,
}));
const mediaStore = createStore<MediaBinState>(
  () =>
    ({
      items: {
        a: { id: 'a', state: 'ready', source: '/m/a.mp4' },
        b: { id: 'b', state: 'pending', source: '/m/b.mp4' },
        c: { id: 'c', state: 'error', source: null },
      },
    }) as unknown as MediaBinState,
);

const MANIFEST = {
  template_id: 2,
  groups: [
    {
      id: 'main',
      scope: 'job',
      label_en: 'Main',
      fields: [
        { path: 'video', type: 'media', label_en: 'Video file', default: '' },
        { path: 'video_box.x', type: 'number', label_en: 'Left', min: 0 },
        { path: 'video_box.mode', type: 'enum', label_en: 'Fit', default: 'fill', options: ['fit', 'fill'] },
        { path: 'background.type', type: 'enum', default: 'tech', options: ['tech', 'color'] },
        { path: 'background.value', type: 'color', default: '#101820', visibleIf: { path: 'background.type', eq: 'color' } },
        { path: 'canvas', type: 'list', default: [1080, 1920], min: 2, max: 2 },
        { path: 'cards', type: 'list', default: [], advanced: 'raw-json' },
        { path: 'odd', type: 'sparkle' },
      ],
    },
    {
      id: 'ident',
      scope: 'template',
      label_en: 'Identity',
      fields: [
        { path: 'name', type: 'text', label_en: 'Header name', label_ar: 'اسم الرأس', default: 'AHMED' },
        { path: 'show_dots', type: 'bool', default: true },
      ],
    },
    {
      id: 'empty',
      scope: 'job',
      fields: [{ path: 'hid', type: 'text', visibleIf: { path: 'background.type', eq: 'image' } }],
    },
  ],
};
const ENTRY = { id: 2, name: 'Lime', desc: '', comingSoon: false, saved: false };

async function setup(opts: { issues?: unknown[]; manifestFails?: boolean } = {}) {
  const api = {
    invoke: async (m: string) =>
      m === 'create'
        ? {
            ok: true,
            result: {
              folder: '/p.mtproj',
              project: { ...emptyProject(), job: { schema_version: 1 }, media: MEDIA },
              media: [],
              warnings: [],
              migrated: false,
            },
          }
        : { ok: true, result: [] },
  } as unknown as MantegleProjectApi;
  const project = createProjectStore({ api: () => api, autosaveMs: 3_600_000 });
  await project.getState().newProject('/p.mtproj');
  const rpc = {
    invoke: async (m: string) => {
      if (m === 'get_manifest') {
        return opts.manifestFails
          ? { ok: false, error: { code: 'MANIFEST_UNKNOWN_TEMPLATE', message: 'none' } }
          : { ok: true, result: MANIFEST };
      }
      if (m === 'validate') return { ok: true, result: { valid: false, issues: opts.issues ?? [] } };
      return { ok: false, error: { code: 'NOPE', message: m } };
    },
  } as unknown as MantegleApi['rpc'];
  const form = createFormStore({ project, rpc: () => rpc });
  disposers.push(() => form.getState().dispose(), () => project.getState().dispose());
  render(<FormRenderer store={form} projectStore={project} mediaStore={mediaStore} />);
  return { project, form };
}
const select = async (form: StoreApi<ReturnType<typeof createFormStore> extends StoreApi<infer S> ? S : never>) => {
  await act(async () => {
    await form.getState().selectTemplate(ENTRY);
  });
};
const job = (p: StoreApi<ProjectState>): Obj => selectProject(p.getState())?.job ?? {};
const el = (id: string) => screen.getByTestId(id);
const change = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });

test('shows_hints_before_a_template_is_selected_and_a_message_for_unsupported_templates', async () => {
  const { form } = await setup({ manifestFails: true });
  expect(el('form-no-template')).toBeTruthy();
  await select(form);
  expect(el('form-manifest-error').textContent).toContain('MANIFEST_UNKNOWN_TEMPLATE');
});

test('every_field_type_renders_the_matching_control', async () => {
  const { form } = await setup();
  await select(form);
  const video = el('input-video') as HTMLSelectElement;
  expect(video.tagName).toBe('SELECT');
  expect(Array.from(video.options).map((o) => [o.value, o.disabled])).toEqual([
    ['', false],
    ['a', false],
    ['b', true],
    ['c', true],
  ]);
  const num = el('input-video_box.x') as HTMLInputElement;
  expect([num.type, num.min, num.value]).toEqual(['number', '0', '']);
  expect((el('input-video_box.mode') as HTMLSelectElement).value).toBe('fill');
  expect((el('input-canvas-0') as HTMLInputElement).value).toBe('1080');
  expect((el('input-canvas-1') as HTMLInputElement).value).toBe('1920');
  expect(el('input-cards').tagName).toBe('TEXTAREA');
  expect(el('field-odd').getAttribute('data-field-type')).toBe('sparkle');
  expect(el('input-odd').tagName).toBe('TEXTAREA');
  expect((el('input-t2.name') as HTMLInputElement).value).toBe('AHMED');
  expect((el('input-t2.show_dots') as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByTestId('field-background.value')).toBeNull();
});

test('fields_appear_inside_their_groups_and_groups_without_visible_fields_are_omitted', async () => {
  const { form } = await setup();
  await select(form);
  expect(within(el('form-group-main')).getByTestId('field-video_box.x')).toBeTruthy();
  expect(within(el('form-group-ident')).getByTestId('field-t2.name')).toBeTruthy();
  expect(within(el('form-group-ident')).queryByTestId('field-video_box.x')).toBeNull();
  expect(screen.queryByTestId('form-group-empty')).toBeNull();
});

test('visibleIf_reveals_and_hides_dependent_fields_as_the_controlling_value_changes', async () => {
  const { form, project } = await setup();
  await select(form);
  change('input-background.type', 'color');
  expect(el('field-background.value').getAttribute('data-field-type')).toBe('color');
  expect(el('input-background.value-swatch')).toBeTruthy();
  expect(job(project)['background']).toEqual({ type: 'color', value: '#101820' }); // the seeded value is kept
  change('input-background.type', 'tech');
  expect(screen.queryByTestId('field-background.value')).toBeNull();
});

test('edits_write_nested_and_namespaced_paths_and_undo_redo_restore_them', async () => {
  const { form, project } = await setup();
  await select(form);
  change('input-t2.name', 'Sara');
  change('input-video_box.x', '40');
  expect(job(project)).toMatchObject({ t2: { name: 'Sara' }, video_box: { x: 40 } });
  act(() => project.getState().undo());
  expect(job(project)['video_box']).toEqual({ mode: 'fill' }); // the seeded default stays, the edit is undone
  expect((el('input-video_box.x') as HTMLInputElement).value).toBe('');
  act(() => project.getState().redo());
  expect((el('input-video_box.x') as HTMLInputElement).value).toBe('40');
  change('input-video_box.x', '');
  expect((job(project)['video_box'] as Obj)['x']).toBeUndefined();
});

test('media_picker_selects_ready_items_ignores_unavailable_ones_and_accepts_a_typed_path', async () => {
  const { form, project } = await setup();
  await select(form);
  change('input-video', 'a');
  expect(job(project)['video']).toBe('/m/a.mp4');
  expect((el('input-video') as HTMLSelectElement).value).toBe('a');
  change('input-video', 'b'); // pending: not selectable
  change('input-video', 'c'); // missing: not selectable
  expect(job(project)['video']).toBe('/m/a.mp4');
  change('input-video-path', '/x/y.mp4');
  expect(job(project)['video']).toBe('/x/y.mp4');
  expect((el('input-video') as HTMLSelectElement).value).toBe('__current__');
});

test('raw_json_fields_commit_only_valid_json', async () => {
  const { form, project } = await setup();
  await select(form);
  change('input-cards', '[{"a"');
  expect(el('input-cards-invalid')).toBeTruthy();
  expect(job(project)['cards']).toEqual([]); // the seeded default, not the broken JSON
  change('input-cards', '[{"a":1}]');
  expect(screen.queryByTestId('input-cards-invalid')).toBeNull();
  expect(job(project)['cards']).toEqual([{ a: 1 }]);
});

test('validation_issues_show_inline_on_visible_fields_and_unknown_paths_stay_listed', async () => {
  const issue = (path: string, message: string) => ({ path, code: 'INVALID_VALUE', message, severity: 'error' });
  const { form } = await setup({
    issues: [
      issue('video_box.x', 'too small'),
      issue('background.value', 'hidden one'),
      issue('t2.name', 'bad name'),
      issue('zzz.unknown', 'mystery'),
    ],
  });
  await select(form);
  await act(async () => {
    await form.getState().validateNow();
  });
  expect(el('field-errors-video_box.x').textContent).toBe('too small');
  expect(el('field-errors-t2.name').textContent).toBe('bad name');
  expect(screen.queryByText('hidden one')).toBeNull();
  expect(el('form-unmapped').textContent).toContain('mystery');
});

test('labels_follow_the_ui_language', async () => {
  const { form } = await setup();
  await select(form);
  expect(within(el('field-t2.name')).getByText('Header name')).toBeTruthy();
  await act(async () => {
    await setLanguage('ar');
  });
  expect(within(el('field-t2.name')).getByText('اسم الرأس')).toBeTruthy();
});
