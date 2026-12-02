import { Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';

// Labels come from Electron roles (localised by the OS/Electron). Full main-side
// localisation of custom menu items is carried over to a later part.
export function buildMenuTemplate(isMac: boolean): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [];
  if (isMac) template.push({ role: 'appMenu' });
  template.push(
    { label: 'File', submenu: [isMac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  );
  return template;
}

export function installAppMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(process.platform === 'darwin')));
}
