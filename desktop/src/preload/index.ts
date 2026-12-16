import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { IPC_CHANNELS, isMenuCommand, matchesEventFilter } from '../shared/ipc';
import type {
  MantegleApi,
  MantegleMenuApi,
  MantegleProjectApi,
  MantegleQueueApi,
  MantegleSettingsApi,
  QueueJob,
  SidecarEvent,
  SidecarLogEntry,
} from '../shared/ipc';

// Subscription helper: the IpcRendererEvent is never handed to the renderer.
function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

// Only a narrow surface is exposed to the renderer (no Node.js access). RPC methods are
// validated against a fixed allowlist in the main process.
const api: MantegleApi = {
  platform: process.platform,
  rpc: {
    invoke: (method, params) => ipcRenderer.invoke(IPC_CHANNELS.rpcInvoke, method, params),
  },
  onEvent: (listener, filter) =>
    subscribe<SidecarEvent>(IPC_CHANNELS.sidecarEvent, (e) => {
      if (matchesEventFilter(e, filter)) listener(e);
    }),
  onLog: (listener) => subscribe<SidecarLogEntry>(IPC_CHANNELS.sidecarLog, listener),
  getLogs: () => ipcRenderer.invoke(IPC_CHANNELS.sidecarLogs),
};
contextBridge.exposeInMainWorld('mantegle', api);

// Project persistence: a second narrow surface (typed method allowlist enforced in the main process).
const projectApi: MantegleProjectApi = {
  invoke: (method, params) => ipcRenderer.invoke(IPC_CHANNELS.projectInvoke, method, params),
  pathForFile: (file) =>
    webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]),
};
contextBridge.exposeInMainWorld('mantegleProject', projectApi);

// File-menu commands (main -> renderer). Only well-formed commands reach the renderer.
const menuApi: MantegleMenuApi = {
  onCommand: (listener) =>
    subscribe<unknown>(IPC_CHANNELS.menuCommand, (value) => {
      if (isMenuCommand(value)) listener(value);
    }),
  popup: (request) => ipcRenderer.invoke(IPC_CHANNELS.menuPopup, request),
};
contextBridge.exposeInMainWorld('mantegleMenu', menuApi);

// Cloud sync (P51B): one narrow invoke, an allowlisted action enforced in the main process.
const cloudApi = { invoke: (request: unknown) => ipcRenderer.invoke(IPC_CHANNELS.cloudInvoke, request) };
contextBridge.exposeInMainWorld('mantegleCloud', cloudApi);

// Render queue (P22): typed method allowlist enforced in the main process; job changes main -> renderer.
const queueApi: MantegleQueueApi = {
  invoke: (method, params) => ipcRenderer.invoke(IPC_CHANNELS.queueInvoke, method, params),
  onChange: (listener) => subscribe<QueueJob>(IPC_CHANNELS.queueEvent, listener),
};
contextBridge.exposeInMainWorld('mantegleQueue', queueApi);

// Settings (P53): one narrow invoke, the method allowlist is enforced in the main process.
const settingsApi: MantegleSettingsApi = {
  invoke: (method, params) => ipcRenderer.invoke(IPC_CHANNELS.settingsInvoke, method, params),
};
contextBridge.exposeInMainWorld('mantegleSettings', settingsApi);
