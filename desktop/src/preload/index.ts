import { contextBridge } from 'electron';
import type { MantegleApi } from '../shared/ipc';

// Only a minimal, read-only surface is exposed to the renderer (no Node.js access).
const api: MantegleApi = {
  platform: process.platform,
};
contextBridge.exposeInMainWorld('mantegle', api);
