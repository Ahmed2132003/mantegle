// App wiring of the captions panel: file writer (project IPC) and manifest loader (engine RPC).
import { projectStore } from '../store';
import type { CaptionsIo, ManifestLike } from './CaptionsPanel';

export const captionsIo: CaptionsIo = {
  writeText: async (path, text) => {
    const api = window.mantegleProject;
    const folder = projectStore.getState().folder;
    if (!api || folder === null) throw new Error('no project is open');
    const out = await api.invoke('writeTextFile', { folder, path, text });
    if (!out.ok) throw new Error(out.error.message);
  },
};

/** get_manifest through the engine RPC; null on any failure (the panel then shows no style controls). */
export async function loadCaptionsManifest(templateId: number): Promise<ManifestLike | null> {
  try {
    const rpc = window.mantegle?.rpc;
    if (!rpc) return null;
    const out = await rpc.invoke('get_manifest', { template_id: templateId });
    return out.ok ? (out.result as ManifestLike) : null;
  } catch {
    return null;
  }
}
