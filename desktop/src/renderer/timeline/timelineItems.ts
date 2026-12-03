// Display model: lane entries + an export_timeline result -> timeline items. Nothing here mutates its inputs.
import type { Span } from './timelineGeometry';
import { hasTrigger, isRecord } from './timelineLanes';
import type { EntryRef, Lane, LaneEntry, LaneId } from './timelineLanes';

export const TIMELINE_KEY = 'mantegle.timeline';

/** Off by default: localStorage 'mantegle.timeline' = '1'. */
export function isTimelineEnabled(): boolean {
  try {
    return window.localStorage.getItem(TIMELINE_KEY) === '1';
  } catch {
    return false;
  }
}

/** The part of an export_timeline result the timeline reads. */
export interface ExportView {
  duration: number;
  items: readonly Span[];
  caption_groups: readonly { groups: readonly (Span & { text?: string })[] }[];
}

export type EndKey = 'end' | 'dur' | 'duration' | null;

export interface TimelineEntryItem extends Span {
  key: string;
  lane: LaneId;
  label: string;
  /** Timed by a trigger in cfg; start/end are what the engine resolved. */
  trigger: boolean;
  /** False when a trigger's time could not be determined from the export. */
  resolved: boolean;
  edit: 'both' | 'move' | 'none';
  ref: EntryRef | null;
  /** The cfg field that stores the length; null = the entry only has a start. */
  endKey: EndKey;
}
export interface ResolvedLane {
  id: LaneId;
  items: TimelineEntryItem[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function endKeyOf(lane: LaneId, data: LaneEntry['data']): EndKey {
  if (num(data['end']) !== null) return 'end';
  if (num(data['dur']) !== null) return 'dur';
  if (num(data['duration']) !== null) return 'duration';
  return hasTrigger(data) && (lane !== 'chapters' || 'end' in data) ? 'end' : null;
}

function labelOf(entry: LaneEntry, lane: LaneId): string {
  for (const k of ['text', 'title', 'name', 'label', 'kicker']) {
    const v = entry.data[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  return `${lane} ${(entry.ref.index ?? 0) + 1}`;
}

/**
 * The window a cfg entry covers, from the export with and without it: the item time windows that disappear.
 * Windows (not sprites) are compared, so items that are only re-laid out still count as present.
 */
export function triggerSpan(base: readonly Span[], without: readonly Span[]): Span | null {
  const id = (s: Span): string => `${s.start.toFixed(4)}|${s.end.toFixed(4)}`;
  const left = new Map<string, number>();
  for (const s of without) left.set(id(s), (left.get(id(s)) ?? 0) + 1);
  const gone = base.filter((s) => {
    const n = left.get(id(s)) ?? 0;
    if (n > 0) left.set(id(s), n - 1);
    return n === 0;
  });
  if (gone.length === 0) return null;
  return {
    start: Math.min(...gone.map((s) => s.start)),
    end: Math.max(...gone.map((s) => s.end)),
  };
}

function entryItem(
  lane: Lane,
  entry: LaneEntry,
  duration: number,
  triggers: ReadonlyMap<string, Span>,
): TimelineEntryItem | null {
  const trigger = hasTrigger(entry.data);
  const endKey = endKeyOf(lane.id, entry.data);
  const base = {
    key: entry.key,
    lane: lane.id,
    label: labelOf(entry, lane.id),
    trigger,
    ref: entry.ref,
    endKey,
  };
  const editable = endKey ? 'both' : 'move';
  if (trigger) {
    const span = triggers.get(entry.key);
    if (!span) return { ...base, start: 0, end: 0, resolved: false, edit: 'none' };
    const end = duration > 0 ? Math.min(span.end, duration) : span.end;
    return { ...base, start: span.start, end, resolved: true, edit: editable };
  }
  const start = num(entry.data['start']);
  if (start === null) return null;
  let end: number;
  if (endKey === 'end') end = num(entry.data['end']) ?? start;
  else if (endKey) end = start + (num(entry.data[endKey]) ?? 0);
  else {
    const later = lane.entries
      .map((e) => num(e.data['start']))
      .filter((s): s is number => s !== null && s > start);
    end = later.length ? Math.min(...later) : Math.max(start, duration);
  }
  return { ...base, start, end, resolved: true, edit: editable };
}

export function resolveTimelineItems(
  lanes: readonly Lane[],
  view: ExportView | null,
  triggers: ReadonlyMap<string, Span> = new Map(),
): ResolvedLane[] {
  const duration = view?.duration ?? 0;
  return lanes.map((lane) => {
    if (lane.id === 'captions') {
      const items = (view?.caption_groups ?? []).flatMap((stream, si) =>
        stream.groups.map(
          (g, gi): TimelineEntryItem => ({
            key: `captions:${si}:${gi}`,
            lane: 'captions',
            label: g.text ?? '',
            start: g.start,
            end: g.end,
            trigger: false,
            resolved: true,
            edit: 'none',
            ref: null,
            endKey: null,
          }),
        ),
      );
      return { id: lane.id, items };
    }
    const items = lane.entries
      .map((e) => entryItem(lane, e, duration, triggers))
      .filter((i): i is TimelineEntryItem => i !== null);
    return { id: lane.id, items };
  });
}

/** Caption cue edges, sorted and unique. */
export function cueTimes(view: ExportView | null): number[] {
  const all = (view?.caption_groups ?? []).flatMap((s) =>
    s.groups.flatMap((g) => [g.start, g.end]),
  );
  return [...new Set(all)].sort((a, b) => a - b);
}

interface BaseMediaItem {
  source: string | null;
  assets: { thumbnails: unknown; waveform: { peaks: readonly number[] } | null };
}

function thumbnailPaths(value: unknown): string[] {
  const list: unknown = isRecord(value)
    ? (value['paths'] ?? value['files'] ?? value['thumbnails'])
    : value;
  if (!Array.isArray(list)) return [];
  return list
    .map((v: unknown) => (isRecord(v) ? v['path'] : v))
    .filter((v): v is string => typeof v === 'string' && v !== '');
}

/** Waveform peaks and thumbnail files of the job's video; empty when the Media Bin has none. */
export function baseMedia(
  video: unknown,
  source: string | null,
  items: Readonly<Record<string, BaseMediaItem>>,
): { peaks: readonly number[]; thumbnails: string[] } {
  const slashes = (p: string): string => p.replace(/\\/g, '/');
  const item =
    (typeof video === 'string' ? items[video] : undefined) ??
    Object.values(items).find(
      (i) => source !== null && i.source !== null && slashes(i.source) === slashes(source),
    );
  return {
    peaks: item?.assets.waveform?.peaks ?? [],
    thumbnails: thumbnailPaths(item?.assets.thumbnails),
  };
}
