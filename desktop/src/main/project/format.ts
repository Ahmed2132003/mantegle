// .mtproj format: layout constants, (de)serialisation, format migration, media location / rebasing / relinking.
// Pure functions only (the filesystem is reached through the injected `exists`).
import { relative, resolve, sep } from 'node:path';
import { PROJECT_FORMAT_VERSION } from '../../shared/ipc';
import type { MediaEntry, MediaStatus, ProjectData } from '../../shared/ipc';

type Obj = Record<string, unknown>;

export const PROJECT_FILE = 'project.json';
export const PROJECT_DIRS = ['media', 'cache', 'exports'] as const;
export const PROJECT_EXT = '.mtproj';

export class ProjectError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProjectError';
    this.code = code;
  }
}

export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const toPosix = (p: string): string => (sep === '\\' ? p.split('\\').join('/') : p);

export const withProjectExt = (p: string): string =>
  p.toLowerCase().endsWith(PROJECT_EXT) ? p : p + PROJECT_EXT;

export type ProjectMigration = (raw: Obj) => Obj;
/** from_version -> step to from_version + 1 (the step must not touch `version`; it is bumped afterwards). */
export const PROJECT_MIGRATIONS: Record<number, ProjectMigration> = {};

export interface ParsedProject {
  project: ProjectData;
  migrated: boolean;
  warnings: string[];
}

export function serializeProject(p: ProjectData): string {
  return JSON.stringify(p, null, 2) + '\n';
}

/** Throws ProjectError: PROJECT_CORRUPT | PROJECT_VERSION_UNSUPPORTED | PROJECT_MIGRATION_FAILED. Never edits files. */
export function parseProject(
  text: string,
  migrations: Record<number, ProjectMigration> = PROJECT_MIGRATIONS,
  target: number = PROJECT_FORMAT_VERSION,
): ParsedProject {
  const corrupt = (m: string) => new ProjectError('PROJECT_CORRUPT', m);
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw corrupt(`${'project.json'} is not valid JSON: ${errMsg(e)}`);
  }
  if (!isObj(raw)) throw corrupt('project.json must contain a JSON object');
  const v0 = raw['version'];
  if (typeof v0 !== 'number' || !Number.isInteger(v0) || v0 < 1) {
    throw corrupt('"version" is missing or not a positive integer');
  }
  if (v0 > target) {
    throw new ProjectError(
      'PROJECT_VERSION_UNSUPPORTED',
      `project format ${v0} is newer than the supported ${target}`,
    );
  }
  let cur: Obj = raw;
  let ver = v0;
  while (ver < target) {
    const step = migrations[ver];
    if (!step) {
      throw new ProjectError('PROJECT_MIGRATION_FAILED', `no migration from project format ${ver}`);
    }
    try {
      cur = { ...step(structuredClone(cur)), version: ver + 1 };
    } catch (e) {
      throw new ProjectError(
        'PROJECT_MIGRATION_FAILED',
        `migration from project format ${ver} failed: ${errMsg(e)}`,
      );
    }
    ver += 1;
  }
  const job = cur['job'];
  const ui = cur['ui'] ?? {};
  const media = cur['media'];
  if (!isObj(job)) throw corrupt('"job" must be an object');
  if (!isObj(ui)) throw corrupt('"ui" must be an object');
  if (!Array.isArray(media)) throw corrupt('"media" must be an array');
  const seen = new Set<string>();
  const entries: MediaEntry[] = [];
  const warnings: string[] = [];
  for (const [i, e] of media.entries()) {
    const id: unknown = isObj(e) ? e['id'] : undefined;
    const path: unknown = isObj(e) ? e['path'] : undefined;
    const originalPath: unknown = isObj(e) ? e['originalPath'] : undefined;
    if (
      typeof id !== 'string' ||
      id === '' ||
      typeof path !== 'string' ||
      typeof originalPath !== 'string'
    ) {
      throw corrupt(`media[${i}] is not a valid media entry`);
    }
    if (seen.has(id)) {
      warnings.push(`DUPLICATE_MEDIA:${id}`);
      continue;
    }
    seen.add(id);
    entries.push({ id, path, originalPath });
  }
  return {
    project: { version: ver, job, ui, media: entries },
    migrated: ver !== v0,
    warnings,
  };
}

/** Absolute location of a media file: the project-relative path first, then the original absolute path. */
export function locate(
  entry: MediaEntry,
  folder: string | null,
  exists: (p: string) => boolean,
): string | null {
  const candidates = [
    folder !== null && entry.path !== '' ? resolve(folder, entry.path) : '',
    entry.originalPath,
  ];
  return candidates.find((c) => c !== '' && exists(c)) ?? null;
}

export function checkMedia(
  media: readonly MediaEntry[],
  folder: string | null,
  exists: (p: string) => boolean,
): MediaStatus[] {
  return media.map((e) => {
    const resolved = locate(e, folder, exists);
    return { id: e.id, status: resolved === null ? 'missing' : 'ok', resolved };
  });
}

/** Re-express every media path relative to `to` (Save As). Missing files keep their intended location. */
export function rebaseMedia(
  media: readonly MediaEntry[],
  from: string,
  to: string,
  exists: (p: string) => boolean,
): MediaEntry[] {
  return media.map((e) => {
    const abs = locate(e, from, exists) ?? (e.path !== '' ? resolve(from, e.path) : e.originalPath);
    if (abs === '') return { ...e };
    return { ...e, path: toPosix(relative(to, abs)), originalPath: abs };
  });
}

/** Point one entry at a replacement file. Throws MEDIA_ENTRY_NOT_FOUND. */
export function relinkMedia(
  media: readonly MediaEntry[],
  id: string,
  newPath: string,
  folder: string | null,
): MediaEntry[] {
  if (!media.some((e) => e.id === id)) {
    throw new ProjectError('MEDIA_ENTRY_NOT_FOUND', `no media entry with id "${id}"`);
  }
  const abs = resolve(newPath);
  return media.map((e) =>
    e.id === id
      ? { ...e, path: folder === null ? '' : toPosix(relative(folder, abs)), originalPath: abs }
      : { ...e },
  );
}
