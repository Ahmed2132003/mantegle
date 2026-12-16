import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { app, BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { LUT_EXTENSIONS } from '../shared/projectLuts';
import { DEFAULT_APP_SETTINGS, IPC_CHANNELS, isMenuPopupRequest, isProjectMethod, isQueueMethod, isRpcMethod, isSettingsMethod } from '../shared/ipc';
import type { MenuCommand, ProjectData, ProjectMethodName, RpcOutcome } from '../shared/ipc';
import { installAppMenu, popupAppMenu } from './menu';
import type { MenuOptions } from './menu';
import { parseCleanupItems } from './project/cacheCleanup';
import { runCloud } from './project/cloudHandlers';
import { ProjectError } from './project/format';
import { sidecarMigrator } from './project/migrate';
import { atomicWriteFile, ProjectService } from './project/service';
import { writeTextFile } from './project/textFile';
import { QueueError, RenderQueue } from './queue/RenderQueue';
import { RpcError, SidecarError, SidecarManager } from './SidecarManager';
import { resolveSidecarLaunch } from './sidecarLaunch';
import { runSettings, settingsStoreFor } from './settings/ipc';
import { appendCrash, crashFromError, crashLogPath, formatCrash } from './settings/crash';
import { buildDiagnosticBundle } from './settings/sanitise';
import { checkOnce } from './settings/updater';
import type { UpdaterLike } from './settings/updater';
import type { CrashRecord } from './settings/crash';

let sidecar: SidecarManager | null = null;
/** P53: the open project, so its cache folder can be measured and cleared with the app's own. */
let projectService: ProjectService | null = null;
/** P53: the settings in force. Loaded before the sidecar starts, so an override is in place from the first launch. */
let settings = { ...DEFAULT_APP_SETTINGS };
let quitting = false;

// Dev vs packaged resolution lives in ./sidecarLaunch.
function sidecarLaunch() {
  return resolveSidecarLaunch({
    isPackaged: app.isPackaged,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    appPath: resolve(app.getAppPath()),
    env: process.env,
    // P53: where the settings say ffmpeg, the cache and the models live.
    overrides: { ffmpegPath: settings.ffmpegPath, cacheDir: settings.cacheDir, modelsDir: settings.modelsDir },
  });
}

/** The fields the engine reads from its environment; changing one means the process must be started again to see it. */
function launchRelevant(a: typeof settings, b: typeof settings): boolean {
  return a.ffmpegPath !== b.ffmpegPath || a.cacheDir !== b.cacheDir || a.modelsDir !== b.modelsDir;
}

/** Stop and start the same manager with the new environment: listeners, the queue and every IPC handler stay as they are. */
function restartSidecar(): void {
  const mgr = sidecar;
  if (!mgr) {
    startSidecar();
    return;
  }
  const launch = sidecarLaunch();
  void mgr
    .stop()
    .then(() => {
      mgr.setLaunchEnv(launch.env);
      return mgr.start();
    })
    .catch((err: unknown) =>
      broadcast(IPC_CHANNELS.sidecarLog, {
        seq: -1,
        ts: Date.now(),
        level: 'error',
        source: 'manager',
        message: `restart after a settings change failed: ${String(err)}`,
      }),
    );
}

/** P53: write a crash down where it can be read later, with paths and the user name taken out. Never throws. */
function recordCrash(record: CrashRecord): void {
  const userData = app.getPath('userData');
  const context = { home: app.getPath('home'), appData: userData, userName: userInfo().username };
  const path = crashLogPath(userData);
  void readFile(path, 'utf8')
    .catch(() => '')
    .then((existing) => writeFile(path, appendCrash(existing, formatCrash(record, context))))
    .catch(() => undefined);
}

/** P53: nothing here swallows a crash; the record is written and the app does what it would have done anyway. */
function registerCrashHandlers(): void {
  process.on('uncaughtException', (error) => recordCrash(crashFromError('uncaught-exception', error)));
  process.on('unhandledRejection', (reason) => recordCrash(crashFromError('unhandled-rejection', reason)));
  app.on('render-process-gone', (_event, _contents, details) =>
    recordCrash({ kind: 'renderer-gone', message: details.reason, detail: { exitCode: details.exitCode } }),
  );
  app.on('child-process-gone', (_event, details) =>
    recordCrash({
      kind: 'child-gone',
      message: details.reason,
      detail: { type: details.type, exitCode: details.exitCode, serviceName: details.serviceName },
    }),
  );
}

/** P53: the bundle the diagnostics button writes: versions, sanitised settings, and the sidecar's own log. */
async function writeDiagnostics(): Promise<{ path: string | null }> {
  const userData = app.getPath('userData');
  const context = { home: app.getPath('home'), appData: userData, userName: userInfo().username };
  const logs = (sidecar?.getLogs() ?? [])
    .map((entry) => `[${new Date(entry.ts).toISOString()}] ${entry.level} ${entry.source}: ${entry.message}`)
    .join('\n');
  const text = buildDiagnosticBundle({
    app: {
      name: 'Mantegle',
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? '',
      platform: process.platform,
      arch: process.arch,
    },
    engine: { ffmpeg_path: settings.ffmpegPath || 'auto' },
    settings: { ...settings } as unknown as Record<string, unknown>,
    logs,
    context,
  });
  const picked = await dialog.showSaveDialog({
    title: 'Save diagnostics',
    defaultPath: join(app.getPath('documents'), 'mantegle-diagnostics.txt'),
    filters: [{ name: 'Diagnostics', extensions: ['txt'] }],
  });
  if (picked.canceled || !picked.filePath) return { path: null };
  await writeFile(picked.filePath, text, 'utf8');
  return { path: picked.filePath };
}

function registerSettingsIpc(): void {
  const store = settingsStoreFor(app.getPath('userData'));
  ipcMain.handle(
    IPC_CHANNELS.settingsInvoke,
    async (_e, method: unknown, params: unknown): Promise<RpcOutcome<unknown>> => {
      if (!isSettingsMethod(method)) return fail('METHOD_NOT_FOUND', 'settings method is not allowed');
      if (method === 'updateCheck') {
        // electron-updater is loaded only here, so nothing about it runs while updates are off.
        const state = await checkOnce(settings, async () => {
          const mod = await import('electron-updater');
          return mod.autoUpdater as unknown as UpdaterLike;
        });
        return { ok: true, result: state };
      }
      if (method === 'diagnostics') {
        try {
          return { ok: true, result: await writeDiagnostics() };
        } catch (err) {
          return fail('DIAGNOSTICS_FAILED', String(err));
        }
      }
      const outcome = await runSettings(method, params, store, {
        // Only these folders may be measured or cleared: the app's own cache, and the open project's.
        roots: () => {
          const folder = projectService?.currentFolder;
          return [join(app.getPath('userData'), 'cache'), ...(folder ? [join(folder, 'cache')] : [])];
        },
      });
      if (!outcome.ok) return outcome;
      if (method === 'save' && 'settings' in outcome.result) {
        const before = settings;
        settings = outcome.result.settings;
        // A saved setting the running engine cannot see would be a setting that does nothing.
        if (launchRelevant(before, settings)) restartSidecar();
      }
      return outcome;
    },
  );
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
    case 'importLut': {
      const folder = str(p['folder']);
      if (!folder || folder !== service.currentFolder) throw new ProjectError('NO_PROJECT', 'no matching project is open');
      const r = await dialog.showOpenDialog({
        title: 'Import LUT', properties: ['openFile'],
        filters: [{ name: 'Lookup tables', extensions: [...LUT_EXTENSIONS] }],
      });
      return r.canceled || !r.filePaths[0] ? null : service.importLut(folder, r.filePaths[0]);
    }
    case 'importBroll': {
      const folder = str(p['folder']);
      const path = str(p['path']);
      if (!folder || !path) throw new ProjectError('WRITE_FAILED', 'the project folder and b-roll file are required');
      return service.importBroll(folder, path);
    }
    case 'saveBrollAttribution': {
      const folder = str(p['folder']);
      const text = p['text'];
      const format = p['format'];
      if (!folder || folder !== service.currentFolder) throw new ProjectError('NO_PROJECT', 'no matching project is open');
      if ((format !== 'csv' && format !== 'md') || typeof text !== 'string' || Buffer.byteLength(text) > 5 * 1024 * 1024) {
        throw new ProjectError('WRITE_FAILED', 'invalid b-roll attribution');
      }
      const r = await dialog.showSaveDialog({ defaultPath: join(folder, 'exports', `broll-attribution.${format}`),
        filters: [{ name: 'B-roll attribution', extensions: [format] }] });
      if (r.canceled || !r.filePath || folder !== service.currentFolder) return null;
      await atomicWriteFile(r.filePath, text);
      return { path: r.filePath };
    }
    case 'pickFile': {
      // P52: the renderer names a kind, never a filter, so it can only ever open the files this app owns.
      if (str(p['kind']) === 'folder') {
        const r = await dialog.showOpenDialog({ title: 'Choose a folder', properties: ['openDirectory', 'createDirectory'] });
        return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
      }
      const kinds: Record<string, { title: string; name: string; extensions: string[] }> = {
        pack: { title: 'Install a pack', name: 'Mantegle packs', extensions: ['mtpack'] },
        brand: { title: 'Open a brand kit', name: 'Brand kits', extensions: ['mtbrand', 'json'] },
        image: { title: 'Choose a logo', name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'webp'] },
      };
      const kind = kinds[str(p['kind']) ?? ''];
      if (!kind) throw new ProjectError('INVALID_PARAMS', 'unknown file kind');
      const title = typeof p['title'] === 'string' && p['title'] ? p['title'] : kind.title;
      const r = await dialog.showOpenDialog({
        title,
        properties: ['openFile'],
        filters: [{ name: kind.name, extensions: kind.extensions }],
      });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    }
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

/** Help > About: the app's own version, plus the runtime it runs on. */
function showAbout(): void {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const detail = `Version ${app.getVersion()}\nElectron ${process.versions.electron}\nChromium ${process.versions.chrome}`;
  if (win && !win.isDestroyed()) {
    void dialog.showMessageBox(win, { type: 'info', title: 'About Mantegle', message: 'Mantegle', detail, buttons: ['OK'] });
  } else {
    dialog.showMessageBox({ type: 'info', title: 'About Mantegle', message: 'Mantegle', detail, buttons: ['OK'] });
  }
}

/** The options every install of the app menu gets, so a rebuild never drops About. */
const menuOptions = (recent?: MenuOptions['recent']): MenuOptions => ({
  send: sendMenuCommand,
  recent,
  about: showAbout,
});

// The in-app menu bar has no native bar to click (autoHideMenuBar), so it asks the main process to open one.
function registerMenuIpc(): void {
  ipcMain.handle(IPC_CHANNELS.menuPopup, (event, request: unknown): boolean => {
    if (!isMenuPopupRequest(request)) return false;
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    return popupAppMenu(request, win);
  });
}

// Methods that change the recent list: the File > Open recent submenu is rebuilt after them.
const RECENT_CHANGING: ReadonlySet<ProjectMethodName> = new Set(['create', 'open', 'saveAs']);

function registerProjectIpc(): void {
  const service = new ProjectService({
    recentFile: join(app.getPath('userData'), 'recent-projects.json'),
    // Opening an older .mtproj migrates its job through the sidecar (null while it is not ready).
    migrateJob: sidecarMigrator(() => sidecar),
  });
  projectService = service;
  const refreshMenu = (): void => {
    void service.recent().then(
      (recent) => installAppMenu(menuOptions(recent)),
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

let renderQueue: RenderQueue | null = null;

// P22: serial render queue + its IPC (own channel). Queue files live in userData, one per project folder.
function registerQueueIpc(mgr: SidecarManager): void {
  const dir = join(app.getPath('userData'), 'render-queues');
  const fileFor = (key: string): string =>
    join(dir, `${createHash('sha1').update(key).digest('hex')}.json`);
  const queue = new RenderQueue({
    rpc: mgr,
    onSidecarEvent: (fn) => mgr.onEvent(fn),
    store: {
      load: async (key) => {
        try {
          return JSON.parse(await readFile(fileFor(key), 'utf8')) as unknown;
        } catch {
          return null;
        }
      },
      save: async (key, data) => {
        await mkdir(dir, { recursive: true });
        const file = fileFor(key);
        await writeFile(`${file}.tmp`, JSON.stringify(data), 'utf8');
        await rename(`${file}.tmp`, file);
      },
    },
    dirExists: (p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
  });
  renderQueue = queue;
  queue.onChange((job, prev) => {
    broadcast(IPC_CHANNELS.queueEvent, job);
    if (job.state === 'done' && prev !== 'done' && Notification.isSupported()) {
      new Notification({ title: 'Mantegle', body: `Export finished: ${job.title}` }).show();
    }
  });
  ipcMain.handle(
    IPC_CHANNELS.queueInvoke,
    async (_e, method: unknown, params: unknown): Promise<RpcOutcome<unknown>> => {
      if (!isQueueMethod(method)) return fail('METHOD_NOT_FOUND', 'queue method is not allowed');
      if (
        params !== undefined &&
        (typeof params !== 'object' || params === null || Array.isArray(params))
      ) {
        return fail('INVALID_PARAMS', 'params must be an object');
      }
      const p = (params ?? {}) as Record<string, unknown>;
      const id = String(p['id'] ?? '');
      try {
        let result: unknown;
        switch (method) {
          case 'list':
            result = await queue.restore(String(p['project'] ?? ''));
            break;
          case 'enqueue':
            result = queue.enqueue(p);
            break;
          case 'cancel':
            result = queue.cancel(id);
            break;
          case 'retry':
            result = queue.retry(id);
            break;
          case 'resume':
            queue.resume();
            result = true;
            break;
          case 'log':
            result = queue.log(id);
            break;
          case 'openFolder': {
            const job = queue.get(id);
            if (!job) return fail('JOB_NOT_FOUND', `unknown render job ${id}`);
            if (existsSync(job.outputPath)) {
              shell.showItemInFolder(job.outputPath);
            } else {
              const err = await shell.openPath(dirname(job.outputPath));
              if (err) return fail('OPEN_FAILED', err);
            }
            result = true;
            break;
          }
          case 'pickFolder': {
            const r = await dialog.showOpenDialog({
              title: 'Export folder',
              properties: ['openDirectory', 'createDirectory'],
            });
            result = r.canceled ? null : (r.filePaths[0] ?? null);
            break;
          }
        }
        return { ok: true, result };
      } catch (err) {
        if (err instanceof QueueError) return fail(err.code, err.message);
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
  registerQueueIpc(mgr);
  ipcMain.handle(IPC_CHANNELS.sidecarLogs, () => mgr.getLogs());
  // Cloud sync (P51B): the token comes from the environment, never from the renderer.
  ipcMain.handle(IPC_CHANNELS.cloudInvoke, (_e, request: unknown) =>
    runCloud(request, {
      baseUrl: process.env.MANTEGLE_CLOUD_URL ?? '',
      token: process.env.MANTEGLE_CLOUD_TOKEN ?? '',
      workDir: join(app.getPath('userData'), 'cloud'),
    }),
  );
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
        return { ok: true, result: await mgr.request(method, params as object | undefined, method === 'render_timeline_proxy' ? 30 * 60_000 : undefined) };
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

app.whenReady().then(async () => {
  registerCrashHandlers();
  installAppMenu(menuOptions());
  registerMenuIpc();
  registerProjectIpc();
  registerSettingsIpc();
  // Read before the sidecar starts, so the first launch already uses the chosen ffmpeg and folders.
  try {
    const loaded = await settingsStoreFor(app.getPath('userData')).load();
    settings = loaded.settings;
  } catch {
    settings = { ...DEFAULT_APP_SETTINGS };
  }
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
  const sc = sidecar;
  // The queue stops listening first, so an unfinished render is never recorded as finished.
  void (renderQueue?.shutdown() ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => sc.stop())
    .finally(() => app.quit());
});
