// @vitest-environment node
import { expect, test, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

vi.mock('electron', () => ({ Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() } }));

import { buildMenuTemplate } from './menu';
import type { MenuCommand } from '../shared/ipc';

const fileItems = (t: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => {
  const file = t.find((m) => m.label === 'File');
  return (file?.submenu ?? []) as MenuItemConstructorOptions[];
};
const byLabel = (items: MenuItemConstructorOptions[], label: string) =>
  items.find((i) => i.label === label);
const press = (i: MenuItemConstructorOptions | undefined) => (i?.click as unknown as () => void)();

test('file_menu_items_send_their_commands', () => {
  const sent: MenuCommand[] = [];
  const items = fileItems(buildMenuTemplate(false, { send: (c) => sent.push(c) }));
  for (const label of ['New project...', 'Open project...', 'Save', 'Save as...']) {
    press(byLabel(items, label));
  }
  expect(sent.map((c) => c.command)).toEqual(['newProject', 'openProject', 'save', 'saveAs']);
  expect(byLabel(items, 'Save')?.accelerator).toBe('CmdOrCtrl+S');
});

test('open_recent_lists_existing_projects_and_sends_the_path', () => {
  const sent: MenuCommand[] = [];
  const items = fileItems(
    buildMenuTemplate(false, {
      send: (c) => sent.push(c),
      recent: [
        { path: '/a/one.mtproj', name: 'one', openedAt: 2, exists: true },
        { path: '/a/gone.mtproj', name: 'gone', openedAt: 1, exists: false },
      ],
    }),
  );
  const sub = byLabel(items, 'Open recent')?.submenu as MenuItemConstructorOptions[];
  expect(sub.map((s) => s.label)).toEqual(['one.mtproj']);
  press(sub[0]);
  expect(sent).toEqual([{ command: 'openRecent', path: '/a/one.mtproj' }]);
});

test('empty_recent_list_shows_a_disabled_placeholder', () => {
  const items = fileItems(buildMenuTemplate(false, { send: () => undefined, recent: [] }));
  const sub = byLabel(items, 'Open recent')?.submenu as MenuItemConstructorOptions[];
  expect(sub).toEqual([{ label: 'No recent projects', enabled: false }]);
});

test('quit_or_close_stays_and_the_default_menu_still_builds', () => {
  const win = fileItems(buildMenuTemplate(false));
  expect(win.some((i) => i.role === 'quit')).toBe(true);
  const mac = fileItems(buildMenuTemplate(true));
  expect(mac.some((i) => i.role === 'close')).toBe(true);
});
