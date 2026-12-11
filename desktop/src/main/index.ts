import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { join, resolve } from 'node:path';
import { IPC_CHANNELS, isProjectMethod, isRpcMethod } from '../shared/ipc';
import type { MenuCommand, ProjectData, ProjectMethodName, RpcOutcome } from '../shared/ipc';
import { installAppMenu } from './menu';
import { parseCleanupItems } from './project/cacheCleanup';
import { ProjectError } from './project/format';
import { sidecarMigrator } from './project/migrate';
import { ProjectService } from './project/service';
import { writeTextFile } from './project/textFile';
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

async function pickProjectPath(kind: 'open' | 'save'): Promise<string | null> {
  if (kind === 'open') {
    const r = await dialog.showOpenDialog({
      title: 'Open Mantegle project',
      properties: ['openDirectory'],
    });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  }
  const r = await dialog.showSaveDialog({
    defaultPath: 'Untitled.mtproj',
    filters: [{ name: 'Mantegle project', extensions: ['mtproj'] }],
  });
  return r.canceled ? null : (r.filePath ?? null);
}

async function runProject(
  service: ProjectService,
  method: ProjectMethodName,
  p: Record<string, unknown>,
): Promise<unknown> {
  const str = (v: unknown): string | undefined =>
    typeof v === 'string' && v !== '' ? v : undefined;
  const project = p['project'] as ProjectData;
  switch (method) {
    case 'create': {
      const path = str(p['path']) ?? (await pickProjectPath('save'));
      return path === null ? null : service.create(path, p['project'] as ProjectData | undefined);
    }
    case 'open': {
      const path = str(p['path']) ?? (await pickProjectPath('open'));
      return path === null ? null : service.open(path);
    }
    case 'save':
      return service.save(project);
    case 'saveAs': {
      const path = str(p['path']) ?? (await pickProjectPath('save'));
      return path === null ? null : service.saveAs(project, path);
    }
    case 'cleanupCache':
      return service.cleanupCache(parseCleanupItems(p['items']));
    case 'recent':
      return service.recent();
    case 'checkMedia':
      return service.checkMedia(project);
    case 'relink':
      return service.relink(project, String(p['id']), String(p['path']));
    case 'pickMedia': {
      const r = await dialog.showOpenDialog({
        title: 'Import media',
        properties: ['openFile', 'multiSelections'],
      });
      return r.canceled ? null : r.filePaths;
    }
    case 'importMedia': {
      const raw: unknown = p['paths'];
      const paths = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
      return service.importMedia(project, paths, p['mode'] === 'copy' ? 'copy' : 'link');
    }
    case 'writeRecovery':
      return service.writeRecovery(project);
    case 'applyRecovery':
      return service.applyRecovery();
    case 'discardRecovery':
      return service.discardRecovery();
    case 'writeTextFile':
      return writeTextFile(p);
  }
}

// Project IPC lives on its own channel; it never touches the sidecar RPC handlers above.
function sendMenuCommand(command: MenuCommand): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.menuCommand, command);
}

// Methods that change the recent list: the File > Open recent submenu is rebuilt after them.
const RECENT_CHANGING: ReadonlySet<ProjectMethodName> = new Set(['create', 'open', 'saveAs']);

function registerProjectIpc(): void {
  const service = new ProjectService({
    recentFile: join(app.getPath('userData'), 'recent-projects.json'),
    // Opening an older .mtproj migrates its job through the sidecar (null while it is not ready).
    migrateJob: sidecarMigrator(() => sidecar),
  });
  const refreshMenu = (): void => {
    void service.recent().then(
      (recent) => installAppMenu({ send: sendMenuCommand, recent }),
      () => undefined,
    );
  };
  refreshMenu();
  ipcMain.handle(
    IPC_CHANNELS.projectInvoke,
    async (_e, method: unknown, params: unknown): Promise<RpcOutcome<unknown>> => {
      if (!isProjectMethod(method))
        return fail('METHOD_NOT_FOUND', 'project method is not allowed');
      if (
        params !== undefined &&
        (typeof params !== 'object' || params === null || Array.isArray(params))
      ) {
        return fail('INVALID_PARAMS', 'params must be an object');
      }
      try {
        const p = (params ?? {}) as Record<string, unknown>;
        const result = await runProject(service, method, p);
        if (RECENT_CHANGING.has(method) && result !== null) refreshMenu();
        return { ok: true, result };
      } catch (err) {
        if (err instanceof ProjectError) return fail(err.code, err.message);
        return fail('INTERNAL', String(err));
      }
    },
  );
}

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
  installAppMenu({ send: sendMenuCommand });
  registerProjectIpc();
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
