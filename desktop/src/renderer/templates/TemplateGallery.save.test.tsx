// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import '../src/i18n';
import { setLanguage } from '../src/i18n';
import { disposeAll, makeForm, ok, openProject, rpcErr, rpcWith } from '../forms/testkit';
import type { Handler } from '../forms/testkit';
import { TemplateGallery } from './TemplateGallery';

afterEach(() => {
  cleanup();
  disposeAll();
});

type State = { templates: unknown[] };
const SAVED = { id: 2, name: 'Neon', desc: '', saved: true, path: '/t/Neon.json', status: 'ok' };
const SAVED_OK = ok({ path: '/t/Neon.json', status: 'ok', issues: [] });

async function setup(handlers: (s: State) => Record<string, Handler>) {
  const project = await openProject({ schema_version: 1, template_id: 2, canvas: [1080, 1920], t2: { accent: '#fff' } });
  const state: State = { templates: [{ id: 1, name: 'Tech HUD', desc: 'Neon' }] };
  const { rpc, calls } = rpcWith({ list_templates: () => ok({ templates: state.templates }), ...handlers(state) });
  const form = makeForm(project, rpc);
  render(<TemplateGallery store={form} />);
  await screen.findByTestId('gallery-list');
  return { calls, state };
}
const nameInput = () => screen.getByTestId('gallery-style-name') as HTMLInputElement;
const setName = (v: string) => fireEvent.change(nameInput(), { target: { value: v } });
const saveBtn = () => screen.getByTestId('gallery-style-save') as HTMLButtonElement;
const click = (id: string) =>
  act(async () => {
    fireEvent.click(screen.getByTestId(id));
  });
const saves = (calls: { method: string; params: unknown }[]) => calls.filter((c) => c.method === 'save_template');

test('saving_a_style_sends_the_current_job_and_the_new_style_appears_in_the_gallery', async () => {
  const { calls } = await setup((s) => ({
    save_template: () => {
      s.templates.push(SAVED);
      return SAVED_OK;
    },
  }));
  expect(saveBtn().disabled).toBe(true);
  setName('   ');
  expect(saveBtn().disabled).toBe(true);
  setName('Neon');
  expect(saveBtn().disabled).toBe(false);
  await click('gallery-style-save');
  expect(await screen.findByTestId('gallery-item-saved:/t/Neon.json')).toBeTruthy();
  expect(saves(calls)[0]?.params).toMatchObject({
    name: 'Neon',
    template: { template_id: 2, canvas: [1080, 1920], t2: { accent: '#fff' } },
  });
  await waitFor(() => expect(nameInput().value).toBe(''));
});

test('an_existing_name_asks_for_confirmation_and_overwrite_retries_with_overwrite_true', async () => {
  let n = 0;
  const { calls } = await setup(() => ({
    save_template: () => (n++ === 0 ? rpcErr('TEMPLATE_EXISTS', 'exists') : SAVED_OK),
  }));
  setName('Neon');
  await click('gallery-style-save');
  expect(await screen.findByTestId('gallery-style-confirm')).toBeTruthy();
  expect(screen.queryByTestId('gallery-style-error')).toBeNull();
  expect(nameInput().value).toBe('Neon');
  await click('gallery-style-overwrite');
  await waitFor(() => expect(screen.queryByTestId('gallery-style-confirm')).toBeNull());
  expect(saves(calls)).toHaveLength(2);
  expect(saves(calls)[1]?.params).toMatchObject({ name: 'Neon', overwrite: true });
  await waitFor(() => expect(nameInput().value).toBe(''));
});

test('cancel_and_editing_the_name_both_dismiss_the_overwrite_confirmation', async () => {
  const { calls } = await setup(() => ({ save_template: () => rpcErr('TEMPLATE_EXISTS', 'exists') }));
  setName('Neon');
  await click('gallery-style-save');
  await screen.findByTestId('gallery-style-confirm');
  await click('gallery-style-cancel');
  expect(screen.queryByTestId('gallery-style-confirm')).toBeNull();
  expect(nameInput().value).toBe('Neon');
  await click('gallery-style-save');
  await screen.findByTestId('gallery-style-confirm');
  setName('Neon 2');
  expect(screen.queryByTestId('gallery-style-confirm')).toBeNull();
  expect(saves(calls)).toHaveLength(2); // neither cancel nor editing saved anything
});

test('another_save_error_is_shown_without_the_overwrite_prompt', async () => {
  await setup(() => ({ save_template: () => rpcErr('TEMPLATE_WRITE_FAILED', 'disk full') }));
  setName('Neon');
  await click('gallery-style-save');
  expect((await screen.findByTestId('gallery-style-error')).textContent).toContain('disk full');
  expect(screen.queryByTestId('gallery-style-confirm')).toBeNull();
  expect(nameInput().value).toBe('Neon');
});

test('the_save_as_style_control_is_localised', async () => {
  await setup(() => ({}));
  await act(async () => {
    await setLanguage('ar');
  });
  try {
    expect(saveBtn().textContent).toBe('حفظ كنمط');
    expect(nameInput().placeholder).toBe('اسم النمط');
  } finally {
    await act(async () => {
      await setLanguage('en');
    });
  }
});
