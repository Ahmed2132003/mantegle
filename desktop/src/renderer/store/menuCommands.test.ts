// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { handleMenuCommand } from './menuCommands';

function fake() {
  const a = {
    newProject: vi.fn(async () => true),
    open: vi.fn(async () => true),
    save: vi.fn(async () => true),
    saveAs: vi.fn(async () => true),
  };
  return { a, store: { getState: () => a } };
}

test('menu_commands_call_the_matching_store_actions', async () => {
  const { a, store } = fake();
  await handleMenuCommand(store, { command: 'newProject' });
  await handleMenuCommand(store, { command: 'openProject' });
  await handleMenuCommand(store, { command: 'openRecent', path: '/x.mtproj' });
  await handleMenuCommand(store, { command: 'save' });
  await handleMenuCommand(store, { command: 'saveAs' });
  expect(a.newProject).toHaveBeenCalledWith();
  expect(a.open.mock.calls).toEqual([[], ['/x.mtproj']]);
  expect(a.save).toHaveBeenCalledTimes(1);
  expect(a.saveAs).toHaveBeenCalledWith();
});

test('open_recent_without_a_path_does_nothing', async () => {
  const { a, store } = fake();
  expect(await handleMenuCommand(store, { command: 'openRecent' })).toBe(false);
  expect(a.open).not.toHaveBeenCalled();
});
