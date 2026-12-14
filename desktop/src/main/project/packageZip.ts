// Turning a desktop project folder into a .mtproj package the server can read (P51B).
//
// The desktop project is a folder (project.json + media/ + cache/ + exports/); the server's package is one zip with
// project.json in the server's shape and the media under media/. This is that conversion and nothing else: it reads the
// folder's own project.json, keeps the job as it is, and carries only media the project actually references.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import * as archiverNs from 'archiver';

type ArchiverFactory = (format: string, options?: { zlib?: { level?: number } }) => archiverNs.Archiver;
// archiver is CommonJS: under some loaders the callable is the namespace itself, under others it is `default`.
const archiver = (((archiverNs as unknown as { default?: ArchiverFactory }).default ?? archiverNs) as unknown) as ArchiverFactory;
import { PROJECT_FILE } from './format';

export interface Packaged {
  path: string;
  bytes: number;
  media: string[];
}

interface MediaEntry {
  id?: string;
  path?: string;
}

const sha256Of = async (path: string): Promise<string> => {
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256');
  hash.update(await readFile(path));
  return hash.digest('hex');
};

/** The server's project.json for a desktop project document. */
export async function packageDocument(folder: string, document: Record<string, unknown>, version: number): Promise<Record<string, unknown>> {
  const job = (document.job ?? {}) as Record<string, unknown>;
  const media = Array.isArray(document.media) ? (document.media as MediaEntry[]) : [];
  const assets: Record<string, unknown>[] = [];
  for (const entry of media) {
    const relative = typeof entry.path === 'string' ? entry.path : '';
    if (!relative) continue;
    // Only what the project folder really holds, and only under media/: a path that escapes is not packaged.
    const normalised = posix.normalize(relative.split('\\').join('/'));
    if (!normalised.startsWith('media/') || normalised.includes('..')) continue;
    const absolute = join(folder, normalised);
    let size = 0;
    try {
      size = (await stat(absolute)).size;
    } catch {
      continue; // a missing media file is not packaged: the package must be self-contained
    }
    assets.push({ name: posix.basename(normalised), size, sha256: await sha256Of(absolute), path: normalised });
  }
  const name = typeof job.name === 'string' && job.name.trim() ? job.name : (document.name as string) || 'project';
  return {
    format: 'mtproj',
    format_version: 1,
    name,
    version,
    template: job.template ?? 1,
    cfg: job,
    assets,
  };
}

/** Write `folder` as a .mtproj zip at `out`. Returns where it landed, how big it is, and which media went in. */
export async function packageFromFolder(folder: string, out: string, version = 1): Promise<Packaged> {
  const raw = JSON.parse(await readFile(join(folder, PROJECT_FILE), 'utf8')) as Record<string, unknown>;
  const document = await packageDocument(folder, raw, version);
  await mkdir(dirname(out), { recursive: true });
  const media = (document.assets as Record<string, unknown>[]).map((asset) => String(asset.path));
  await new Promise<void>((resolve, reject) => {
    const stream = createWriteStream(out);
    const zip = archiver('zip', { zlib: { level: 6 } });
    stream.on('close', () => resolve());
    stream.on('error', reject);
    zip.on('error', reject);
    zip.pipe(stream);
    zip.append(JSON.stringify(document, null, 1), { name: 'project.json' });
    for (const member of media) zip.append(createReadStream(join(folder, member)), { name: member });
    void zip.finalize();
  });
  return { path: out, bytes: (await stat(out)).size, media };
}
