import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { join, resolve } from 'node:path';
import { IPC_CHANNELS, isRpcMethod } from '../shared/ipc';
import type { RpcOutcome } from '../shared/ipc';
import { installAppMenu } from './menu';
import { RpcError, SidecarError, SidecarManager } from './SidecarManager';

let sidecar: SidecarManager | null = null;
let quitting = false;

// Dev: `python montage.py --serve` from the repo root (override: MANTEGLE_PYTHON, MANTEGLE_REPO_ROOT).
// Packaged: <resources>/engine/mantegle-engine[.exe] --serve (the binary itself is produced by P23A).
function sidecarLaunch(): { pythonPath: string; args: string[]; cwd: string } {
  if (app.isPackaged) {
    const exe = process.platform === 'win32' ? 'mantegle-engine.exe' : 'mantegle-engine';
    return {
      pythonPath: join(process.resourcesPath, 'engine', exe),
      args: ['--serve'],
      cwd: process.resourcesPath,
    };
  }
  const repoRoot = process.env['MANTEGLE_REPO_ROOT'] ?? resolve(app.getAppPath(), '..');
  return {
    pythonPath: process.env['MANTEGLE_PYTHON'] ?? 'python',
    args: [join(repoRoot, 'montage.py'), '--serve'],
    cwd: repoRoot,
  };
}

function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

const fail = (code: string, message: string): RpcOutcome<never> => ({
  ok: false,
  error: { code, message },
});

function startSidecar(): void {
  if (sidecar) return;
  const mgr = new SidecarManager({
    ...sidecarLaunch(),
    requestTimeoutMs: 120_000,
    onLog: (entry) => broadcast(IPC_CHANNELS.sidecarLog, entry),
  });
  sidecar = mgr;
  mgr.onEvent((event) => broadcast(IPC_CHANNELS.sidecarEvent, event));
  ipcMain.handle(IPC_CHANNELS.sidecarLogs, () => mgr.getLogs());
  ipcMain.handle(
    IPC_CHANNELS.rpcInvoke,
    async (_e, method: unknown, params: unknown): Promise<RpcOutcome<unknown>> => {
      if (!isRpcMethod(method)) return fail('METHOD_NOT_FOUND', 'method is not allowed');
      if (
        params !== undefined &&
        (typeof params !== 'object' || params === null || Array.isArray(params))
      ) {
        return fail('INVALID_PARAMS', 'params must be an object');
      }
      try {
        return { ok: true, result: await mgr.request(method, params as object | undefined) };
      } catch (err) {
        if (err instanceof RpcError) return { ok: false, error: err.info };
        if (err instanceof SidecarError) return fail(err.code, err.message);
        return fail('INTERNAL', String(err));
      }
    },
  );
  // Never blocks the main process; startup failures are reported through the log stream.
  mgr.start().catch(() => undefined);
}

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    autoHideMenuBar: true,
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
  installAppMenu();
  startSidecar();
  start();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) start();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (quitting || !sidecar) return;
  quitting = true;
  event.preventDefault();
  void sidecar.stop().finally(() => app.quit());
});
