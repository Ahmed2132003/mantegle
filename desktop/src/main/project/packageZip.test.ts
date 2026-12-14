// Folder -> .mtproj, read back with an independent unzip: the document shape and the media bytes both have to survive.
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { packageFromFolder } from './packageZip';

async function projectFolder(media: Record<string, Buffer> = { 'media/clip.mp4': Buffer.from('clip-bytes') }) {
  const folder = await mkdtemp(join(tmpdir(), 'pkg-'));
  await mkdir(join(folder, 'media'), { recursive: true });
  for (const [relative, bytes] of Object.entries(media)) await writeFile(join(folder, relative), bytes);
  await writeFile(
    join(folder, 'project.json'),
    JSON.stringify({
      version: 1,
      job: { template: 3, canvas: [1080, 1920], name: 'Desktop project' },
      ui: {},
      media: Object.keys(media).map((path, index) => ({ id: `m${index}`, path, originalPath: path })),
    }),
  );
  return folder;
}

async function unzip(path: string): Promise<Map<string, Buffer>> {
  const yauzl = (await import('yauzl')).default;
  return new Promise((resolve, reject) => {
    const out = new Map<string, Buffer>();
    yauzl.open(path, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err);
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) return reject(streamErr);
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => {
            out.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => resolve(out));
      zip.readEntry();
    });
  });
}

describe('packageFromFolder', () => {
  it('carries the job as the cfg, the media under media/, and its checksum', async () => {
    const folder = await projectFolder();
    const out = join(await mkdtemp(join(tmpdir(), 'pkg-out-')), 'p.mtproj');
    const packaged = await packageFromFolder(folder, out, 4);
    expect(packaged.media).toEqual(['media/clip.mp4']);
    const entries = await unzip(out);
    const document = JSON.parse(entries.get('project.json')!.toString());
    expect(document.format).toBe('mtproj');
    expect(document.format_version).toBe(1);
    expect(document.version).toBe(4);
    expect(document.name).toBe('Desktop project');
    expect(document.template).toBe(3);
    expect(document.cfg.canvas).toEqual([1080, 1920]);
    expect(entries.get('media/clip.mp4')!.toString()).toBe('clip-bytes');
    expect(document.assets[0].sha256).toBe(createHash('sha256').update(Buffer.from('clip-bytes')).digest('hex'));
    expect(document.assets[0].size).toBe(10);
  });

  it('leaves out media the folder does not have, so the package is self-contained', async () => {
    const folder = await projectFolder({ 'media/here.mp4': Buffer.from('x') });
    const raw = JSON.parse(await readFile(join(folder, 'project.json'), 'utf8'));
    raw.media.push({ id: 'm9', path: 'media/gone.mp4', originalPath: 'media/gone.mp4' });
    await writeFile(join(folder, 'project.json'), JSON.stringify(raw));
    const out = join(await mkdtemp(join(tmpdir(), 'pkg-out-')), 'p.mtproj');
    const packaged = await packageFromFolder(folder, out);
    expect(packaged.media).toEqual(['media/here.mp4']);
  });

  it('refuses to package a media path that escapes the project folder', async () => {
    const folder = await projectFolder({ 'media/here.mp4': Buffer.from('x') });
    const raw = JSON.parse(await readFile(join(folder, 'project.json'), 'utf8'));
    raw.media.push({ id: 'm9', path: '../secret.mp4', originalPath: '../secret.mp4' });
    await writeFile(join(folder, 'project.json'), JSON.stringify(raw));
    const out = join(await mkdtemp(join(tmpdir(), 'pkg-out-')), 'p.mtproj');
    const packaged = await packageFromFolder(folder, out);
    expect(packaged.media).toEqual(['media/here.mp4']);
  });
});
