// Project lifecycle (main process, no Electron imports): .mtproj folders, atomic persistence, recent projects,
// relinking. Every write goes through one queue, so autosave can never interleave with a manual save.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { ENGINE_SCHEMA_VERSION, PROJECT_FORMAT_VERSION, emptyProject } from '../../shared/ipc';
import type {
  CacheCleanupItem,
  ImportMode,
  ImportResult,
  MediaStatus,
  OpenResult,
  ProjectData,
  RecentProject,
  RecoverySnapshot,
  SaveResult,
} from '../../shared/ipc';
import {
  PROJECT_DIRS,
  PROJECT_FILE,
  ProjectError,
  checkMedia,
  errMsg,
  parseProject,
  rebaseMedia,
  relinkMedia,
  serializeProject,
  withProjectExt,
} from './format';
import { cleanupCacheFiles } from './cacheCleanup';
import { importMediaFiles } from './mediaImport';
import { copyBroll, copyLut, copyManagedAssets } from './assetImport';

type Obj = Record<string, unknown>;

export const TMP_SUFFIX = '.tmp';
/** Autosave recovery snapshot, kept apart from project.json: <folder>/recovery/autosave.json. */
export const RECOVERY_DIR = 'recovery';
export const RECOVERY_FILE = 'autosave.json';

export interface FsOps {
  rename(from: string, to: string): Promise<void>;
}
const realOps: FsOps = { rename };

/** Write to a temp file next to `path`, fsync, then rename over `path`. On any failure `path` is left untouched. */
export async function atomicWriteFile(
  path: string,
  data: string,
  ops: FsOps = realOps,
): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}${TMP_SUFFIX}`;
  try {
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(data, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await ops.rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw new ProjectError('WRITE_FAILED', `cannot write ${basename(path)}: ${errMsg(e)}`);
  }
}

/** Delete project.json.*.tmp left behind by an interrupted write; returns how many were removed. */
export async function removeStaleTemps(folder: string): Promise<number> {
  let names: string[] = [];
  try {
    names = await readdir(folder);
  } catch {
    return 0;
  }
  const stale = names.filter((n) => n.startsWith(`${PROJECT_FILE}.`) && n.endsWith(TMP_SUFFIX));
  await Promise.all(stale.map((n) => rm(join(folder, n), { force: true })));
  return stale.length;
}

/** Keep a copy of a project.json that is about to be overwritten by a newer format / job schema (or is unreadable). */
async function backupBeforeOverwrite(file: string): Promise<void> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return; // nothing to protect
  }
  let tag = 'unreadable';
  try {
    const raw = JSON.parse(text.replace(/^\uFEFF/, '')) as Obj | null;
    const v = raw?.['version'];
    const job = raw?.['job'] as Obj | undefined;
    const s = job?.['schema_version'];
    const sv = typeof s === 'number' ? s : 0;
    if (typeof v === 'number' && v >= PROJECT_FORMAT_VERSION && sv >= ENGINE_SCHEMA_VERSION) return;
    tag = `v${typeof v === 'number' ? v : 0}.s${sv}`;
  } catch {
    // keep the "unreadable" tag
  }
  const bak = join(dirname(file), `project.${tag}.bak.json`);
  if (!existsSync(bak)) await copyFile(file, bak);
}

interface RecentEntry {
  path: string;
  openedAt: number;
}
export interface RecentOptions {
  ops?: FsOps;
  now?: () => number;
  exists?: (p: string) => boolean;
  max?: number;
}

/** Most-recent-first list of project folders, persisted atomically as JSON. Best effort: it never throws. */
export class RecentStore {
  private readonly file: string;
  private readonly ops: FsOps;
  private readonly now: () => number;
  private readonly exists: (p: string) => boolean;
  private readonly max: number;

  constructor(file: string, o: RecentOptions = {}) {
    this.file = file;
    this.ops = o.ops ?? realOps;
    this.now = o.now ?? Date.now;
    this.exists = o.exists ?? existsSync;
    this.max = o.max ?? 10;
  }

  private async read(): Promise<RecentEntry[]> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      if (!Array.isArray(raw)) return [];
      return raw.filter(
        (e): e is RecentEntry =>
          typeof e === 'object' &&
          e !== null &&
          typeof (e as Obj)['path'] === 'string' &&
          typeof (e as Obj)['openedAt'] === 'number',
      );
    } catch {
      return [];
    }
  }

  async list(): Promise<RecentProject[]> {
    return (await this.read()).map((e) => ({
      path: e.path,
      name: basename(e.path).replace(/\.mtproj$/i, ''),
      openedAt: e.openedAt,
      exists: this.exists(join(e.path, PROJECT_FILE)),
    }));
  }

  async add(folder: string): Promise<void> {
    const p = resolve(folder);
    const rest = (await this.read()).filter((e) => resolve(e.path) !== p);
    const next = [{ path: p, openedAt: this.now() }, ...rest].slice(0, this.max);
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await atomicWriteFile(this.file, JSON.stringify(next, null, 2), this.ops);
    } catch {
      // the recent list is a convenience, never a failure
    }
  }
}

/**
 * Engine job-schema migration hook: receives a copy of the job, returns the migrated job (may be async).
 * Returning null means "the engine is not reachable": the job opens unchanged with JOB_MIGRATION_PENDING.
 */
export type JobMigrator = (job: Obj) => Promise<Obj | null> | Obj | null;

export interface ProjectServiceOptions {
  recentFile: string;
  ops?: FsOps;
  now?: () => number;
  exists?: (p: string) => boolean;
  /** Without it a job older than ENGINE_SCHEMA_VERSION opens unchanged with a JOB_MIGRATION_PENDING warning. */
  migrateJob?: JobMigrator;
}

export class ProjectService {
  private folder: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly recentStore: RecentStore;
  private readonly ops: FsOps;
  private readonly exists: (p: string) => boolean;
  private readonly now: () => number;
  private readonly migrator: JobMigrator | undefined;

  constructor(o: ProjectServiceOptions) {
    this.ops = o.ops ?? realOps;
    this.exists = o.exists ?? existsSync;
    this.now = o.now ?? Date.now;
    this.migrator = o.migrateJob;
    this.recentStore = new RecentStore(o.recentFile, {
      ops: this.ops,
      now: o.now,
      exists: this.exists,
    });
  }

  get currentFolder(): string | null {
    return this.folder;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Validates a renderer-supplied project (never trusted) by a serialise + parse round trip. */
  private static valid(project: unknown): ProjectData {
    return parseProject(serializeProject(project as ProjectData)).project;
  }

  private async ensureLayout(folder: string): Promise<void> {
    await mkdir(folder, { recursive: true });
    for (const d of PROJECT_DIRS) await mkdir(join(folder, d), { recursive: true });
  }

  private async write(folder: string, project: ProjectData): Promise<void> {
    const text = serializeProject(project);
    parseProject(text); // refuse to persist something that could not be opened again
    await this.ensureLayout(folder);
    const file = join(folder, PROJECT_FILE);
    await backupBeforeOverwrite(file);
    await atomicWriteFile(file, text, this.ops);
    await this.clearRecovery(folder); // the snapshot is older than what was just saved
  }

  private recoveryPath(folder: string): string {
    return join(folder, RECOVERY_DIR, RECOVERY_FILE);
  }

  private async clearRecovery(folder: string): Promise<boolean> {
    try {
      await rm(this.recoveryPath(folder));
      return true;
    } catch {
      return false; // nothing to remove (or not removable: open() still ignores a snapshot older than project.json)
    }
  }

  /** The snapshot, if it exists, parses, and is not older than project.json. Anything else yields a warning or null. */
  private async readRecovery(folder: string, warnings: string[]): Promise<RecoverySnapshot | null> {
    const file = this.recoveryPath(folder);
    let snapMtime: number;
    try {
      snapMtime = (await stat(file)).mtimeMs;
    } catch {
      return null;
    }
    try {
      const raw = JSON.parse(await readFile(file, 'utf8')) as {
        savedAt?: unknown;
        project?: unknown;
      };
      const project = ProjectService.valid(raw.project);
      if (typeof raw.savedAt !== 'number') throw new Error('savedAt missing');
      const projectMtime = (await stat(join(folder, PROJECT_FILE))).mtimeMs;
      if (snapMtime < projectMtime) {
        await this.clearRecovery(folder); // stale: project.json was saved after it
        return null;
      }
      return { savedAt: raw.savedAt, project };
    } catch {
      warnings.push('RECOVERY_CORRUPT');
      return null;
    }
  }

  /** Writes the autosave snapshot (atomic). project.json is never touched. */
  writeRecovery(project: ProjectData): Promise<{ savedAt: number }> {
    return this.enqueue(async () => {
      if (this.folder === null) throw new ProjectError('NO_PROJECT', 'no project is open');
      const p = ProjectService.valid(project);
      const savedAt = this.now();
      await mkdir(join(this.folder, RECOVERY_DIR), { recursive: true });
      await atomicWriteFile(
        this.recoveryPath(this.folder),
        JSON.stringify({ savedAt, project: p }),
        this.ops,
      );
      return { savedAt };
    });
  }

  /** Makes the snapshot the saved project (project.json is backed up like any overwrite), then removes it. */
  applyRecovery(): Promise<SaveResult> {
    return this.enqueue(async () => {
      if (this.folder === null) throw new ProjectError('NO_PROJECT', 'no project is open');
      const snap = await this.readRecovery(this.folder, []);
      if (snap === null)
        throw new ProjectError('NO_RECOVERY', 'there is no recovery snapshot to apply');
      await this.write(this.folder, snap.project);
      return { folder: this.folder, project: snap.project };
    });
  }

  discardRecovery(): Promise<{ discarded: boolean }> {
    return this.enqueue(async () => {
      if (this.folder === null) throw new ProjectError('NO_PROJECT', 'no project is open');
      return { discarded: await this.clearRecovery(this.folder) };
    });
  }

  private async migrateJob(job: Obj, warnings: string[]): Promise<{ job: Obj; changed: boolean }> {
    const v = job['schema_version'];
    const ver = typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
    if (ver > ENGINE_SCHEMA_VERSION) {
      throw new ProjectError(
        'PROJECT_JOB_SCHEMA_UNSUPPORTED',
        `job schema_version ${ver} is newer than the supported ${ENGINE_SCHEMA_VERSION}`,
      );
    }
    if (ver === ENGINE_SCHEMA_VERSION) return { job, changed: false };
    if (!this.migrator) {
      warnings.push(`JOB_MIGRATION_PENDING:${ver}`);
      return { job, changed: false };
    }
    try {
      const migrated = await this.migrator(structuredClone(job));
      if (migrated === null) {
        warnings.push(`JOB_MIGRATION_PENDING:${ver}`);
        return { job, changed: false };
      }
      return { job: migrated, changed: true };
    } catch (e) {
      throw new ProjectError(
        'PROJECT_MIGRATION_FAILED',
        `job migration from schema_version ${ver} failed: ${errMsg(e)}`,
      );
    }
  }

  create(path: string, project?: ProjectData): Promise<OpenResult> {
    return this.enqueue(async () => {
      const folder = resolve(withProjectExt(path));
      if (this.exists(join(folder, PROJECT_FILE))) {
        throw new ProjectError('PROJECT_EXISTS', `a project already exists in ${folder}`);
      }
      const p = project === undefined ? emptyProject() : ProjectService.valid(project);
      await this.write(folder, p);
      this.folder = folder;
      await this.recentStore.add(folder);
      return {
        folder,
        project: p,
        media: checkMedia(p.media, folder, this.exists),
        warnings: [],
        migrated: false,
      };
    });
  }

  /** Reads and migrates in memory only: nothing on disk changes until the next save (which backs the old file up). */
  open(path: string): Promise<OpenResult> {
    return this.enqueue(async () => {
      const folder = resolve(path);
      let text: string;
      try {
        text = await readFile(join(folder, PROJECT_FILE), 'utf8');
      } catch (e) {
        throw new ProjectError(
          'PROJECT_NOT_FOUND',
          `no ${PROJECT_FILE} in ${folder}: ${errMsg(e)}`,
        );
      }
      const parsed = parseProject(text);
      const warnings = [...parsed.warnings];
      const m = await this.migrateJob(parsed.project.job, warnings);
      const project: ProjectData = { ...parsed.project, job: m.job };
      await removeStaleTemps(folder);
      this.folder = folder;
      const recovery = await this.readRecovery(folder, warnings);
      if (recovery !== null) warnings.push('RECOVERY_AVAILABLE');
      await this.recentStore.add(folder);
      return {
        folder,
        project,
        media: checkMedia(project.media, folder, this.exists),
        warnings,
        migrated: parsed.migrated || m.changed,
        ...(recovery !== null ? { recovery } : {}),
      };
    });
  }

  save(project: ProjectData): Promise<SaveResult> {
    return this.enqueue(async () => {
      if (this.folder === null) throw new ProjectError('NO_PROJECT', 'no project is open');
      const p = ProjectService.valid(project);
      await this.write(this.folder, p);
      return { folder: this.folder, project: p };
    });
  }

  /** Writes to a new folder. Media files are not copied: entries are re-expressed relative to the new folder. */
  saveAs(project: ProjectData, path: string): Promise<SaveResult> {
    return this.enqueue(async () => {
      const to = resolve(withProjectExt(path));
      const p = ProjectService.valid(project);
      const next: ProjectData = {
        ...p,
        media: rebaseMedia(p.media, this.folder ?? to, to, this.exists),
      };
      if (this.folder && this.folder !== to) {
        await mkdir(to, { recursive: true });
        await copyManagedAssets(p.job, this.folder, to);
      }
      await this.write(to, next);
      this.folder = to;
      await this.recentStore.add(to);
      return { folder: to, project: next };
    });
  }

  importLut(expectedFolder: string, path: string): Promise<{ path: string }> {
    return this.enqueue(async () => {
      if (this.folder === null || this.folder !== expectedFolder) {
        throw new ProjectError('NO_PROJECT', 'the project changed during LUT import');
      }
      return copyLut(this.folder, path);
    });
  }

  importBroll(expectedFolder: string, path: string): Promise<{ path: string }> {
    return this.enqueue(async () => {
      if (this.folder === null || this.folder !== expectedFolder) {
        throw new ProjectError('NO_PROJECT', 'the project changed during b-roll import');
      }
      return copyBroll(this.folder, path);
    });
  }

  recent(): Promise<RecentProject[]> {
    return this.recentStore.list();
  }

  checkMedia(project: ProjectData): MediaStatus[] {
    return checkMedia(ProjectService.valid(project).media, this.folder, this.exists);
  }

  relink(project: ProjectData, id: string, path: string): ProjectData {
    const p = ProjectService.valid(project);
    return { ...p, media: relinkMedia(p.media, id, path, this.folder) };
  }

  /** Links or copies files into the open project (originals are only read). The caller applies the new entries as an edit. */
  importMedia(project: ProjectData, paths: string[], mode: ImportMode): Promise<ImportResult> {
    return this.enqueue(async () => {
      if (this.folder === null) throw new ProjectError('NO_PROJECT', 'no project is open');
      return importMediaFiles(ProjectService.valid(project), this.folder, paths, mode);
    });
  }

  /** Deletes the generated cache files of removed media from <project>/cache (see cacheCleanup.ts). Originals are never touched. */
  cleanupCache(items: CacheCleanupItem[]): Promise<{ removed: number }> {
    return this.enqueue(async () => {
      if (this.folder === null) throw new ProjectError('NO_PROJECT', 'no project is open');
      return cleanupCacheFiles(this.folder, items);
    });
  }
}
