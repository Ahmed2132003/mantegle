import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { BROLL_EXTENSIONS, mapProjectBroll } from '../../shared/projectBroll';
import { LUT_EXTENSIONS, mapProjectLuts } from '../../shared/projectLuts';
import { ProjectError } from './format';

async function assetFolder(folder: string, kind: 'luts' | 'broll'): Promise<string> {
  const root = await realpath(folder);
  const directory = join(root, kind);
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== directory) throw new ProjectError('WRITE_FAILED', 'the project asset folder must not be redirected');
  return directory;
}

export async function copyLut(folder: string, source: string): Promise<{ path: string }> {
  const ext = extname(source).toLowerCase().slice(1);
  if (!(LUT_EXTENSIONS as readonly string[]).includes(ext) || !(await stat(source)).isFile()) {
    throw new ProjectError('WRITE_FAILED', 'choose a .cube, .3dl, .dat or .m3d file');
  }
  const name = `${randomUUID()}.${ext}`;
  await copyFile(source, join(await assetFolder(folder, 'luts'), name), constants.COPYFILE_EXCL);
  return { path: `luts/${name}` };
}

export async function copyManagedAssets(job: Record<string, unknown>, from: string, to: string): Promise<void> {
  if (from === to) return;
  const paths = new Set<string>();
  mapProjectLuts(job, (path) => { paths.add(path); return path; });
  mapProjectBroll(job, (path) => { paths.add(path); return path; });
  if (!paths.size) return;
  for (const path of paths) {
    const source = join(from, path);
    const kind = path.startsWith('luts/') ? 'luts' : 'broll';
    const target = join(await assetFolder(to, kind), path.slice(kind.length + 1));
    if (await realpath(source) !== join(await realpath(from), path)) {
      throw new ProjectError('WRITE_FAILED', 'the source asset must be inside the project');
    }
    try {
      await copyFile(source, target, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // A previous Save As may already have copied this immutable import. Do not overwrite it.
      if (await realpath(target) !== target || !(await readFile(source)).equals(await readFile(target))) throw error;
    }
  }
}

export async function copyBroll(folder: string, source: string): Promise<{ path: string }> {
  const cache = join(await realpath(folder), 'cache', 'broll');
  const actual = await realpath(source);
  const ext = extname(actual).toLowerCase();
  if (!BROLL_EXTENSIONS.includes(ext) || dirname(actual) !== cache || !(await stat(actual)).isFile()) {
    throw new ProjectError('WRITE_FAILED', 'the downloaded b-roll file was not found in this project cache');
  }
  const name = `${randomUUID()}${ext}`;
  await copyFile(actual, join(await assetFolder(folder, 'broll'), name), constants.COPYFILE_EXCL);
  return { path: `broll/${name}` };
}
