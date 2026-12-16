// The sync client, against a fake fetch: what it sends, and what it makes of each answer.
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importToCloud, openFromCloud, pushProject } from './cloudSync';

const options = (fetchImpl: typeof fetch) => ({ baseUrl: 'http://server', token: 'tok', fetchImpl });

async function packageFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cloudsync-'));
  const path = join(dir, 'project.mtproj');
  await writeFile(path, Buffer.from('zip-bytes'));
  return path;
}

describe('pushProject', () => {
  it('sends the base version and the package, and reads the new version back', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ conflict: false, project: { id: 'p1', version: 4 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const outcome = await pushProject({ ...options(fetchImpl), projectId: 'p1', baseVersion: 3, packagePath: await packageFile() });
    expect(outcome).toEqual({ kind: 'pushed', projectId: 'p1', version: 4 });
    expect(calls[0].url).toBe('http://server/api/projects/p1/sync/');
    expect(calls[0].init?.method).toBe('POST');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Token tok');
    const form = calls[0].init?.body as FormData;
    expect(form.get('base_version')).toBe('3');
    expect(form.get('package')).toBeTruthy();
  });

  it('turns a 409 into a conflict that names the copy and the server version', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          conflict: true,
          detail: 'this device started from version 1 and the project is at version 2; both copies were kept',
          server_version: 2,
          copy: { id: 'copy-1' },
        }),
        { status: 409 },
      )) as unknown as typeof fetch;
    const outcome = await pushProject({ ...options(fetchImpl), projectId: 'p1', baseVersion: 1, packagePath: await packageFile() });
    expect(outcome).toEqual({
      kind: 'conflict',
      projectId: 'p1',
      version: 2,
      copyId: 'copy-1',
      detail: 'this device started from version 1 and the project is at version 2; both copies were kept',
    });
  });

  it('reports a refused push instead of pretending it worked', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ package: ['the package has no project.json'] }), { status: 400 })) as unknown as typeof fetch;
    const outcome = await pushProject({ ...options(fetchImpl), projectId: 'p1', baseVersion: 1, packagePath: await packageFile() });
    expect(outcome).toEqual({ kind: 'failed', status: 400, detail: 'the package has no project.json' });
  });
});

describe('openFromCloud', () => {
  it('writes the package where it was told to', async () => {
    const fetchImpl = (async () =>
      new Response(Buffer.from('downloaded-zip'), { status: 200 })) as unknown as typeof fetch;
    const into = await mkdtemp(join(tmpdir(), 'cloudsync-open-'));
    const result = await openFromCloud({ ...options(fetchImpl), projectId: 'p1', into });
    expect('path' in result && result.path).toBe(join(into, 'project.mtproj'));
    if ('path' in result) expect((await readFile(result.path)).toString()).toBe('downloaded-zip');
  });

  it('reports a missing project as a failure', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ detail: 'no such project' }), { status: 404 })) as unknown as typeof fetch;
    const into = await mkdtemp(join(tmpdir(), 'cloudsync-open-'));
    const result = await openFromCloud({ ...options(fetchImpl), projectId: 'p1', into });
    expect('failed' in result).toBe(true);
    if ('failed' in result) expect(result.failed).toEqual({ kind: 'failed', status: 404, detail: 'no such project' });
  });
});

describe('importToCloud', () => {
  it('creates a new project and returns its id and version', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ id: 'new-1', name: 'From desktop', version: 1 }), { status: 201 })) as unknown as typeof fetch;
    const outcome = await importToCloud({ ...options(fetchImpl), packagePath: await packageFile() });
    expect(outcome).toEqual({ kind: 'imported', projectId: 'new-1', version: 1, name: 'From desktop' });
  });
});
