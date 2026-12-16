// @vitest-environment node
import { expect, test, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

vi.mock('electron', () => ({ Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() } }));

import { Menu } from 'electron';
import { buildMenuTemplate, installAppMenu, popupAppMenu } from './menu';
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

test('the_help_menu_opens_about_and_is_disabled_without_a_handler', () => {
  const about = vi.fn();
  const items = (t: MenuItemConstructorOptions[]) =>
    (t.find((m) => m.label === 'Help')?.submenu ?? []) as MenuItemConstructorOptions[];
  const withAbout = items(buildMenuTemplate(false, { send: () => undefined, about }));
  expect(withAbout.map((i) => i.label)).toEqual(['About Mantegle']);
  press(withAbout[0]);
  expect(about).toHaveBeenCalledTimes(1);
  expect(items(buildMenuTemplate(false))[0].enabled).toBe(false);
});

test('the_in_app_bar_opens_the_matching_submenu_and_refuses_an_unknown_one', () => {
  const help = vi.fn();
  const file = vi.fn();
  vi.mocked(Menu.buildFromTemplate).mockReturnValue({
    items: [
      { label: 'File', submenu: { popup: file } },
      { label: 'Help', submenu: { popup: help } },
    ],
  } as unknown as ReturnType<typeof Menu.buildFromTemplate>);
  installAppMenu({ send: () => undefined });
  expect(popupAppMenu({ menu: 'help', x: 10.4, y: 39.6 })).toBe(true);
  expect(help).toHaveBeenCalledWith({ window: undefined, x: 10, y: 40 });
  expect(popupAppMenu({ menu: 'view', x: 0, y: 0 })).toBe(false);
  expect(file).not.toHaveBeenCalled();
});
