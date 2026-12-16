// @vitest-environment jsdom
// The in-app menu bar: the File/Edit/View/Help labels are buttons that open the app menu's own submenus, because the
// window hides the native menu bar (autoHideMenuBar) and the labels used to be dead text.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import { MenuBar } from './Panels';
import type { MantegleMenuApi, MenuPopupRequest } from '../../../shared/ipc';

const installMenuApi = (popup: (request: MenuPopupRequest) => Promise<boolean>): void => {
  const api: MantegleMenuApi = { onCommand: () => () => undefined, popup };
  (window as unknown as { mantegleMenu?: MantegleMenuApi }).mantegleMenu = api;
};

beforeEach(async () => {
  await act(async () => {
    await setLanguage('en');
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { mantegleMenu?: MantegleMenuApi }).mantegleMenu;
});

test('each_label_opens_its_own_menu_where_it_was_clicked', () => {
  const popup = vi.fn(async () => true);
  installMenuApi(popup);
  render(<MenuBar />);
  for (const menu of ['file', 'edit', 'view', 'help'] as const) {
    fireEvent.click(screen.getByTestId(`menu-${menu}`));
    expect(popup).toHaveBeenLastCalledWith({ menu, x: 0, y: 0 });
  }
  expect(popup).toHaveBeenCalledTimes(4);
});

test('a_click_is_a_no_op_without_the_electron_menu_api', () => {
  render(<MenuBar />);
  expect(screen.getByTestId('menu-bar').textContent).toContain('File');
  // jsdom has no getBoundingClientRect layout and no window.mantegleMenu: the click must not throw.
  fireEvent.click(screen.getByTestId('menu-edit'));
  expect(screen.getByTestId('menu-edit').getAttribute('aria-haspopup')).toBe('menu');
});

test('the_labels_follow_the_language', async () => {
  await act(async () => {
    await setLanguage('ar');
  });
  render(<MenuBar />);
  expect(screen.getByTestId('menu-file').textContent).toBe('ملف');
  expect(screen.getByTestId('menu-help').textContent).toBe('مساعدة');
  await act(async () => {
    await setLanguage('en');
  });
});
