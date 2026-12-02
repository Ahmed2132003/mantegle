import { app, BrowserWindow, dialog } from 'electron';
import { join } from 'node:path';

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => win.show());

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) {
    await win.loadURL(devUrl);
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

function start(): void {
  createWindow().catch((err: unknown) => {
    dialog.showErrorBox('Mantegle: failed to load the renderer', String(err));
    app.quit();
  });
}

app.whenReady().then(() => {
  start();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) start();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
