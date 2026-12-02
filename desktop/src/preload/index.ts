import { contextBridge } from 'electron';

// Only a minimal, read-only surface is exposed to the renderer (no Node.js access).
contextBridge.exposeInMainWorld('mantegle', {
  platform: process.platform,
});
