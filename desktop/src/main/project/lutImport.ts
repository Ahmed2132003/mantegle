import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { LUT_EXTENSIONS, mapProjectLuts } from '../../shared/projectLuts';
import { ProjectError } from './format';

async function lutFolder(folder: string): Promise<string> {
  const root = await realpath(folder);
  const directory = join(root, 'luts');
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== directory) throw new ProjectError('WRITE_FAILED', 'the LUT folder must not be redirected');
  return directory;
}

export async function copyLut(folder: string, source: string): Promise<{ path: string }> {
  const ext = extname(source).toLowerCase().slice(1);
  if (!(LUT_EXTENSIONS as readonly string[]).includes(ext) || !(await stat(source)).isFile()) {
    throw new ProjectError('WRITE_FAILED', 'choose a .cube, .3dl, .dat or .m3d file');
  }
  const name = `${randomUUID()}.${ext}`;
  await copyFile(source, join(await lutFolder(folder), name), constants.COPYFILE_EXCL);
  return { path: `luts/${name}` };
}

export async function copyManagedLuts(job: Record<string, unknown>, from: string, to: string): Promise<void> {
  if (from === to) return;
  const paths = new Set<string>();
  mapProjectLuts(job, (path) => { paths.add(path); return path; });
  if (!paths.size) return;
  const directory = await lutFolder(to);
  for (const path of paths) {
    const source = join(from, path);
    const target = join(directory, path.slice('luts/'.length));
    if (await realpath(source) !== join(await realpath(from), path)) {
      throw new ProjectError('WRITE_FAILED', 'the source LUT must be inside the project LUT folder');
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
