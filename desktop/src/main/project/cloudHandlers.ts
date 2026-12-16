// The main process's cloud entry point (P51B): package the open project, then push it, open one, or import one.
//
// The renderer never sees a path or a token: it asks for an action by name, this module packages the folder and calls
// cloudSync, and every answer comes back as one CloudOutcome the panel can switch on.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CloudOutcome, CloudRequest } from '../../shared/ipc';
import { importToCloud, openFromCloud, pushProject } from './cloudSync';
import { packageFromFolder } from './packageZip';

export interface CloudConfig {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  workDir?: string;
}

const isRequest = (value: unknown): value is CloudRequest => {
  if (typeof value !== 'object' || value === null) return false;
  const action = (value as Record<string, unknown>).action;
  return action === 'push' || action === 'open' || action === 'import';
};

/** Run one cloud action. Never throws: a bad request is a `failed` outcome with a readable reason. */
export async function runCloud(request: unknown, config: CloudConfig): Promise<CloudOutcome> {
  if (!config.baseUrl || !config.token) {
    return { kind: 'failed', status: 0, detail: 'the cloud is not set up: MANTEGLE_CLOUD_URL and MANTEGLE_CLOUD_TOKEN' };
  }
  if (!isRequest(request)) return { kind: 'failed', status: 0, detail: 'unknown cloud action' };
  const workDir = config.workDir ?? join(tmpdir(), 'mantegle-cloud');
  try {
    if (request.action === 'push') {
      const packaged = await packageFromFolder(request.folder, join(workDir, `${request.projectId}.mtproj`), request.version);
      return await pushProject({
        ...config,
        projectId: request.projectId,
        baseVersion: request.version,
        packagePath: packaged.path,
      });
    }
    if (request.action === 'import') {
      const packaged = await packageFromFolder(request.folder, join(workDir, `import-${Date.now()}.mtproj`), request.version ?? 1);
      return await importToCloud({ ...config, packagePath: packaged.path });
    }
    const opened = await openFromCloud({ ...config, projectId: request.projectId, into: request.into });
    if ('failed' in opened) return opened.failed;
    return { kind: 'pushed', projectId: request.projectId, version: opened.version };
  } catch (error) {
    return { kind: 'failed', status: 0, detail: error instanceof Error ? error.message : String(error) };
  }
}
