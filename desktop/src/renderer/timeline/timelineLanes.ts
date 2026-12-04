// Lane provider API: which module lanes a job configures and which cfg entries each lane holds.
// Module keys are looked up at the job root and in the active template block (`t<template_id>`).

export type LaneId =
  | 'captions'
  | 'chapters'
  | 'cards'
  | 'tiles'
  | 'scenes'
  | 'split'
  | 'broll'
  | 'texts';

export type JobData = Record<string, unknown>;

/** Where an entry lives in the job; `index` is null when the value at `path` is the entry itself. */
export interface EntryRef {
  path: readonly string[];
  index: number | null;
}
export interface LaneEntry {
  key: string;
  ref: EntryRef;
  data: Readonly<JobData>;
}
export interface LaneProvider {
  id: LaneId;
  configured(job: JobData): boolean;
  entries(job: JobData): LaneEntry[];
}
export interface Lane {
  id: LaneId;
  entries: LaneEntry[];
}

export const isRecord = (v: unknown): v is JobData =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function hasTrigger(data: Readonly<JobData>): boolean {
  const v = data['trigger'];
  return v !== undefined && v !== null && v !== '' && v !== false;
}

function valueAt(job: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((v, k) => (isRecord(v) ? v[k] : undefined), job);
}

export function entryAt(job: unknown, ref: EntryRef): JobData | null {
  const value = valueAt(job, ref.path);
  const entry: unknown =
    ref.index === null ? value : Array.isArray(value) ? value[ref.index] : undefined;
  return isRecord(entry) ? entry : null;
}

/** A copy of the job without one entry (used to find what that entry contributes to the export). */
export function withoutEntry(job: JobData, ref: EntryRef): JobData {
  const copy = JSON.parse(JSON.stringify(job)) as JobData;
  const parent = valueAt(copy, ref.path.slice(0, -1));
  const key = ref.path[ref.path.length - 1];
  if (!isRecord(parent) || key === undefined) return copy;
  const value = parent[key];
  if (ref.index === null) delete parent[key];
  else if (Array.isArray(value)) value.splice(ref.index, 1);
  return copy;
}

export function moduleProvider(id: LaneId, keys: readonly string[]): LaneProvider {
  const entries = (job: JobData): LaneEntry[] => {
    const block = `t${Number(job['template_id']) || 1}`;
    const out: LaneEntry[] = [];
    const add = (path: string[], index: number | null, data: unknown): void => {
      if (!isRecord(data)) return;
      out.push({ key: `${path.join('.')}:${index ?? '-'}`, ref: { path, index }, data });
    };
    for (const path of keys.flatMap((k) => [[k], [block, k]])) {
      const value = valueAt(job, path);
      if (Array.isArray(value)) value.forEach((data, index) => add(path, index, data));
      else if (isRecord(value) && ('start' in value || hasTrigger(value))) add(path, null, value);
    }
    return out;
  };
  return { id, entries, configured: (job) => entries(job).length > 0 };
}

/** Captions come from export_timeline's caption groups (their times live in the SRT files). */
const captionsProvider: LaneProvider = {
  id: 'captions',
  configured: (job) => {
    const caps = job['captions'];
    if (Array.isArray(caps)) return caps.length > 0;
    return isRecord(caps) && Boolean(job['srt']);
  },
  entries: () => [],
};

export const DEFAULT_LANE_PROVIDERS: readonly LaneProvider[] = [
  captionsProvider,
  moduleProvider('chapters', ['chapters']),
  moduleProvider('cards', ['cards']),
  moduleProvider('tiles', ['tiles']),
  moduleProvider('scenes', ['scenes']),
  moduleProvider('split', ['split', 'splits']),
  moduleProvider('broll', ['broll', 'b_roll', 'video_layers']),
  moduleProvider('texts', ['texts']),
];

export function deriveLanes(
  job: JobData,
  providers: readonly LaneProvider[] = DEFAULT_LANE_PROVIDERS,
): Lane[] {
  return providers
    .filter((p) => p.configured(job))
    .map((p) => ({ id: p.id, entries: p.entries(job) }));
}
