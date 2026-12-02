// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import '../src/i18n';
import type { MantegleApi } from '../../shared/ipc';
import { createFormStore } from '../forms/formStore';
import { createProjectStore } from '../store/projectStore';
import { TemplateGallery } from './TemplateGallery';

const disposers: (() => void)[] = [];
afterEach(() => {
  cleanup();
  disposers.splice(0).forEach((d) => d());
});

const TEMPLATES: Record<string, unknown>[] = [
  { id: 1, name: 'Tech HUD', desc: 'Neon HUD layout', coming_soon: false },
  { id: 5, name: 'Template 4', desc: 'Not ready', coming_soon: true },
  { id: 2, name: 'my-style', desc: '', coming_soon: false, saved: true, path: '/t/my-style.json', status: 'warning' },
];

function setup(opts: { noApi?: boolean } = {}) {
  const state = { templates: TEMPLATES, failing: false, calls: [] as { method: string; params: unknown }[] };
  const rpc = {
    invoke: async (method: string, params?: unknown) => {
      state.calls.push({ method, params });
      if (method === 'list_templates') {
        return state.failing
          ? { ok: false, error: { code: 'BOOM', message: 'engine down' } }
          : { ok: true, result: { templates: state.templates } };
      }
      if (method === 'get_manifest') {
        return { ok: true, result: { template_id: 1, groups: [{ id: 'g', fields: [{ path: 'video', type: 'media' }] }] } };
      }
      return { ok: false, error: { code: 'NOPE', message: method } };
    },
  } as unknown as MantegleApi['rpc'];
  const project = createProjectStore({ api: () => undefined });
  const form = createFormStore({ project, rpc: () => (opts.noApi ? undefined : rpc) });
  disposers.push(() => form.getState().dispose(), () => project.getState().dispose());
  render(<TemplateGallery store={form} />);
  return { state, form };
}
const text = (id: string) => screen.getByTestId(id).textContent;

test('gallery_shows_names_and_descriptions_from_list_templates_and_saved_styles_alongside', async () => {
  const { state } = setup();
  await screen.findByTestId('gallery-list');
  expect(state.calls[0]).toEqual({ method: 'list_templates', params: { include_saved: true } });
  expect(text('gallery-name-t:1')).toBe('Tech HUD');
  expect(text('gallery-desc-t:1')).toBe('Neon HUD layout');
  const saved = screen.getByTestId('gallery-item-saved:/t/my-style.json');
  expect(saved.getAttribute('data-saved')).toBe('true');
  expect(text('gallery-name-saved:/t/my-style.json')).toBe('my-style');
  expect(screen.getByTestId('gallery-saved-saved:/t/my-style.json')).toBeTruthy();
  expect(screen.queryByTestId('gallery-saved-t:1')).toBeNull();
  expect((screen.getByTestId('gallery-item-t:5') as HTMLButtonElement).disabled).toBe(true);
});

test('clicking_a_card_selects_it_and_loads_its_manifest', async () => {
  const { state, form } = setup();
  await screen.findByTestId('gallery-list');
  fireEvent.click(screen.getByTestId('gallery-item-t:1'));
  await waitFor(() => expect(screen.getByTestId('gallery-item-t:1').getAttribute('aria-pressed')).toBe('true'));
  expect(state.calls.some((c) => c.method === 'get_manifest')).toBe(true);
  expect(form.getState().manifest?.groups).toHaveLength(1);
});

test('refresh_reflects_a_newly_saved_style', async () => {
  const { state } = setup();
  await screen.findByTestId('gallery-list');
  state.templates = [
    ...TEMPLATES,
    { id: 3, name: 'fresh-style', desc: '', coming_soon: false, saved: true, path: '/t/fresh.json', status: 'ok' },
  ];
  fireEvent.click(screen.getByTestId('gallery-refresh'));
  expect(await screen.findByTestId('gallery-item-saved:/t/fresh.json')).toBeTruthy();
});

test('a_failed_reload_shows_an_error_and_keeps_the_previous_cards', async () => {
  const { state } = setup();
  await screen.findByTestId('gallery-list');
  state.failing = true;
  fireEvent.click(screen.getByTestId('gallery-refresh'));
  expect((await screen.findByTestId('gallery-error')).textContent).toContain('engine down');
  expect(screen.getByTestId('gallery-item-t:1')).toBeTruthy();
});

test('without_a_sidecar_api_the_gallery_is_empty_and_silent', async () => {
  setup({ noApi: true });
  await act(async () => {});
  expect(screen.getByTestId('gallery-empty')).toBeTruthy();
  expect(screen.queryByTestId('gallery-error')).toBeNull();
});
