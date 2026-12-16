// Project sync with the render server (P51B): open a project from the cloud, push one back, and report a conflict honestly.
//
// The server keeps versions and never overwrites: a push whose base version is stale comes back 409 with a copy of the
// incoming work as its own project. This module does the HTTP and turns every answer into one shape the UI can switch on.
// `fetch` is injected so the whole thing is tested without a network.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type SyncOutcome =
  | { kind: 'pushed'; projectId: string; version: number }
  | { kind: 'imported'; projectId: string; version: number; name: string }
  | { kind: 'conflict'; projectId: string; version: number; copyId: string; detail: string }
  | { kind: 'failed'; status: number; detail: string };

export interface SyncOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

const json = async (response: Response): Promise<Record<string, unknown>> => {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const detailOf = (body: Record<string, unknown>): string => {
  const detail = body.detail;
  if (typeof detail === 'string' && detail) return detail;
  const pkg = body.package;
  if (Array.isArray(pkg) && typeof pkg[0] === 'string') return pkg[0];
  return 'the server refused the request';
};

const numberAt = (body: Record<string, unknown>, key: string, fallback: number): number => {
  const value = body[key];
  return typeof value === 'number' ? value : fallback;
};

const idAt = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Push a .mtproj the desktop built, saying which server version it started from. */
export async function pushProject(
  options: SyncOptions & { projectId: string; baseVersion: number; packagePath: string },
): Promise<SyncOutcome> {
  const doFetch = options.fetchImpl ?? fetch;
  const bytes = await readFile(options.packagePath);
  const form = new FormData();
  form.append('base_version', String(options.baseVersion));
  form.append('package', new Blob([bytes], { type: 'application/zip' }), 'project.mtproj');
  const response = await doFetch(`${options.baseUrl}/api/projects/${options.projectId}/sync/`, {
    method: 'POST',
    headers: { Authorization: `Token ${options.token}` },
    body: form,
  });
  const body = await json(response);
  if (response.status === 409) {
    const copy = (body.copy ?? {}) as Record<string, unknown>;
    return {
      kind: 'conflict',
      projectId: options.projectId,
      version: numberAt(body, 'server_version', options.baseVersion),
      copyId: idAt(copy.id),
      detail: detailOf(body),
    };
  }
  if (response.status !== 200) return { kind: 'failed', status: response.status, detail: detailOf(body) };
  const project = (body.project ?? {}) as Record<string, unknown>;
  return { kind: 'pushed', projectId: idAt(project.id) || options.projectId, version: numberAt(project, 'version', 0) };
}

/** Download a project's package into `into` and say where it landed. */
export async function openFromCloud(
  options: SyncOptions & { projectId: string; into: string },
): Promise<{ path: string; version: number } | { failed: SyncOutcome }> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(`${options.baseUrl}/api/projects/${options.projectId}/package/`, {
    headers: { Authorization: `Token ${options.token}` },
  });
  if (response.status !== 200) {
    return { failed: { kind: 'failed', status: response.status, detail: detailOf(await json(response)) } };
  }
  const path = join(options.into, 'project.mtproj');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, Buffer.from(await response.arrayBuffer()));
  return { path, version: numberAt(await json(response), 'version', 0) };
}

/** Import a package as a brand-new cloud project (a first push, or a conflict the user wants as its own project). */
export async function importToCloud(
  options: SyncOptions & { packagePath: string },
): Promise<SyncOutcome> {
  const doFetch = options.fetchImpl ?? fetch;
  const bytes = await readFile(options.packagePath);
  const form = new FormData();
  form.append('package', new Blob([bytes], { type: 'application/zip' }), 'project.mtproj');
  const response = await doFetch(`${options.baseUrl}/api/projects/import/`, {
    method: 'POST',
    headers: { Authorization: `Token ${options.token}` },
    body: form,
  });
  const body = await json(response);
  if (response.status !== 201) return { kind: 'failed', status: response.status, detail: detailOf(body) };
  return { kind: 'imported', projectId: idAt(body.id), version: numberAt(body, 'version', 1), name: String(body.name ?? '') };
}
