import { Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { basename } from 'node:path';
import type { MenuCommand, RecentProject } from '../shared/ipc';

/** What the File menu needs from the app: where commands go, and the recent list for "Open recent". */
export interface MenuOptions {
  /** Delivers a menu command to the renderer (open/save-as dialogs are opened by the main process on request). */
  send(command: MenuCommand): void;
  recent?: readonly RecentProject[];
}

const noop: MenuOptions = { send: () => undefined, recent: [] };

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
  );
  return template;
}

export function installAppMenu(opts: MenuOptions = noop): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(buildMenuTemplate(process.platform === 'darwin', opts)),
  );
}
