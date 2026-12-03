// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { createStore } from 'zustand/vanilla';
import '../src/i18n';
import { setLanguage } from '../src/i18n';
import type { MediaBinState } from '../store/mediaStore';
import { FormRenderer } from './FormRenderer';
import type { Obj } from './model';
import { disposeAll, jobOf, makeForm, ok, openProject, rpcErr, rpcWith } from './testkit';
import type { Handler } from './testkit';

afterEach(() => {
  cleanup();
  disposeAll();
});

const mediaStore = createStore<MediaBinState>(() => ({ items: {} }) as unknown as MediaBinState);
const MANIFEST = {
  template_id: 3,
  groups: [
    {
      id: 'panel',
      scope: 'template',
      gate: 'panel.on',
      label_en: 'Panel',
      fields: [
        { path: 'panel.on', type: 'bool', default: false },
        { path: 'panel.start', type: 'time', default: null, min: 0, max: 600 },
        { path: 'panel.trigger', type: 'trigger', default: '' },
        { path: 'panel.odd', type: 'trigger', default: null },
      ],
    },
    { id: 'text', scope: 'job', fields: [{ path: 'caption.font', type: 'font', default: null, label_en: 'Caption font' }] },
  ],
};
const FONTS = { fonts: [{ name: 'Cairo', file: 'Cairo.ttf', path: '/f/Cairo.ttf' }, { name: 'Noto', file: 'Noto.otf', path: '/f/Noto.otf' }] };

async function setup(handlers: Record<string, Handler> = {}) {
  const project = await openProject({ schema_version: 1 });
  const { rpc, calls } = rpcWith({ get_manifest: () => ok(MANIFEST), ...handlers });
  const form = makeForm(project, rpc);
  render(<FormRenderer store={form} projectStore={project} mediaStore={mediaStore} />);
  await act(async () => {
    await form.getState().selectTemplate({ id: 3, name: 'T3', desc: '', comingSoon: false, saved: false });
  });
  return { project, form, calls };
}
const el = (id: string) => screen.getByTestId(id);
const change = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });
type Panel = { on?: unknown; start?: unknown; trigger?: unknown };
const t3Of = (job: Obj): Obj => (job['t3'] ?? {}) as Obj;
const panel = (job: Obj): Panel => (t3Of(job)['panel'] ?? {}) as Panel;

test('the_gate_hides_the_other_fields_until_it_is_switched_on', async () => {
  const { project } = await setup();
  expect(el('field-t3.panel.on')).toBeTruthy();
  expect(screen.queryByTestId('field-t3.panel.start')).toBeNull();
  fireEvent.click(el('input-t3.panel.on'));
  expect(panel(jobOf(project)).on).toBe(true);
  expect(el('field-t3.panel.start').getAttribute('data-field-type')).toBe('time');
  fireEvent.click(el('input-t3.panel.on'));
  expect(screen.queryByTestId('field-t3.panel.start')).toBeNull();
});

test('time_is_a_seconds_number_input_with_step_and_range', async () => {
  const { project } = await setup();
  fireEvent.click(el('input-t3.panel.on'));
  const input = el('input-t3.panel.start') as HTMLInputElement;
  expect([input.type, input.step, input.min, input.max, input.value]).toEqual(['number', '0.1', '0', '600', '']);
  change('input-t3.panel.start', '12.5');
  expect(panel(jobOf(project)).start).toBe(12.5);
  expect((el('input-t3.panel.start') as HTMLInputElement).value).toBe('12.5');
  change('input-t3.panel.start', '');
  expect(panel(jobOf(project)).start).toBeUndefined();
  expect(panel(jobOf(project)).on).toBe(true);
});

test('trigger_is_a_text_phrase_and_any_other_value_falls_back_to_raw_json', async () => {
  const { project, form } = await setup();
  fireEvent.click(el('input-t3.panel.on'));
  const phrase = el('input-t3.panel.trigger') as HTMLInputElement;
  expect([phrase.tagName, phrase.type, phrase.value]).toEqual(['INPUT', 'text', '']);
  change('input-t3.panel.trigger', 'open sesame');
  expect(panel(jobOf(project)).trigger).toBe('open sesame');
  expect(el('input-t3.panel.odd').tagName).toBe('INPUT'); // unset (null default) is still a phrase
  act(() => form.getState().setValue('t3.panel.odd', { at: 1 }));
  expect(el('input-t3.panel.odd').tagName).toBe('TEXTAREA');
  expect((el('input-t3.panel.odd') as HTMLTextAreaElement).value).toContain('"at": 1');
});

test('font_picker_lists_fonts_once_writes_the_choice_and_accepts_a_typed_name_or_path', async () => {
  const { project, calls } = await setup({ list_fonts: () => ok(FONTS) });
  const select = el('input-caption.font') as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBe(3));
  expect(Array.from(select.options).map((o) => o.value)).toEqual(['', '/f/Cairo.ttf', '/f/Noto.otf']);
  change('input-caption.font', '/f/Cairo.ttf');
  expect((jobOf(project)['caption'] as Obj)['font']).toBe('/f/Cairo.ttf');
  expect((el('input-caption.font') as HTMLSelectElement).value).toBe('/f/Cairo.ttf');
  expect(el('input-caption.font-preview').textContent).toBe('Cairo');
  change('input-caption.font-path', 'C:\\Windows\\Fonts\\Arial.ttf');
  expect((el('input-caption.font') as HTMLSelectElement).value).toBe('__current__');
  expect(el('input-caption.font-preview').textContent).toBe('Arial');
  change('input-caption.font-path', 'Tahoma');
  expect((jobOf(project)['caption'] as Obj)['font']).toBe('Tahoma');
  change('input-caption.font', '');
  expect((jobOf(project)['caption'] as Obj)['font']).toBeUndefined();
  expect(screen.queryByTestId('input-caption.font-preview')).toBeNull();
  expect(calls.filter((c) => c.method === 'list_fonts')).toHaveLength(1);
});

test('an_empty_or_failing_font_list_still_allows_a_manual_path', async () => {
  const { project } = await setup({ list_fonts: () => rpcErr('BOOM') });
  const select = el('input-caption.font') as HTMLSelectElement;
  expect(select.options.length).toBe(1);
  change('input-caption.font-path', '/my/font.ttf');
  expect((jobOf(project)['caption'] as Obj)['font']).toBe('/my/font.ttf');
  expect(el('input-caption.font-preview').textContent).toBe('font');
});

test('the_font_picker_is_localised', async () => {
  await setup({ list_fonts: () => ok({ fonts: [] }) });
  await act(async () => {
    await setLanguage('ar');
  });
  try {
    expect((el('input-caption.font') as HTMLSelectElement).options[0]?.textContent).toBe('الخط الافتراضي');
  } finally {
    await act(async () => {
      await setLanguage('en');
    });
  }
});
