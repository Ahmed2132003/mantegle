import { Menu } from 'electron';
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron';
import { basename } from 'node:path';
import type { MenuCommand, MenuMenuName, MenuPopupRequest, RecentProject } from '../shared/ipc';

/** What the File menu needs from the app: where commands go, and the recent list for "Open recent". */
export interface MenuOptions {
  /** Delivers a menu command to the renderer (open/save-as dialogs are opened by the main process on request). */
  send(command: MenuCommand): void;
  recent?: readonly RecentProject[];
  /** Help > About. The app shows its version; omitted means the item is disabled. */
  about?: () => void;
}

const noop: MenuOptions = { send: () => undefined, recent: [] };

/** The app menu's top-level labels, in the order buildMenuTemplate adds them. */
const MENU_LABELS: Record<MenuMenuName, string> = {
  file: 'File',
  edit: 'Edit',
  view: 'View',
  help: 'Help',
};

/** The menu most recently installed, so the in-app bar can open one of its submenus. */
let applicationMenu: Menu | null = null;

function recentSubmenu(opts: MenuOptions): MenuItemConstructorOptions[] {
  const items = (opts.recent ?? []).filter((r) => r.exists);
  if (items.length === 0) return [{ label: 'No recent projects', enabled: false }];
  return items.map((r) => ({
    label: basename(r.path) || r.path,
    click: () => opts.send({ command: 'openRecent', path: r.path }),
  }));
}

// Standard roles stay localised by the OS/Electron. Custom File items use English labels until the main-side
// localisation part lands.
export function buildMenuTemplate(
  isMac: boolean,
  opts: MenuOptions = noop,
): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [];
  if (isMac) template.push({ role: 'appMenu' });
  template.push(
    {
      label: 'File',
      submenu: [
        {
          label: 'New project...',
          accelerator: 'CmdOrCtrl+N',
          click: () => opts.send({ command: 'newProject' }),
        },
        {
          label: 'Open project...',
          accelerator: 'CmdOrCtrl+O',
          click: () => opts.send({ command: 'openProject' }),
        },
        { label: 'Open recent', submenu: recentSubmenu(opts) },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => opts.send({ command: 'save' }) },
        {
          label: 'Save as...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => opts.send({ command: 'saveAs' }),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About Mantegle',
          enabled: opts.about !== undefined,
          click: () => opts.about?.(),
        },
      ],
    },
  );
  return template;
}

export function installAppMenu(opts: MenuOptions = noop): void {
  applicationMenu = Menu.buildFromTemplate(
    buildMenuTemplate(process.platform === 'darwin', opts),
  );
  Menu.setApplicationMenu(applicationMenu);
}

/**
 * Opens one top-level menu of the app menu at a point in the window. The window keeps its menu bar hidden
 * (autoHideMenuBar), so the renderer's own bar calls this to show the same menu a click on the native bar would.
 * Returns false when the app menu has no such submenu (before it is installed, or on a build without it).
 */
export function popupAppMenu(request: MenuPopupRequest, window?: BrowserWindow): boolean {
  const label = MENU_LABELS[request.menu];
  const item = applicationMenu?.items.find((entry) => entry.label === label);
  const submenu = item?.submenu;
  if (!submenu) return false;
  submenu.popup({ window, x: Math.round(request.x), y: Math.round(request.y) });
  return true;
}
