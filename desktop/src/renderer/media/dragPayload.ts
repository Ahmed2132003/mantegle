// Drag payload of a media item. Future consumers (preview P16, timeline) read it with readMediaDragPayload; nothing consumes it here.
export const MEDIA_DRAG_MIME = 'application/x-mantegle-media';

export interface MediaDragPayload {
  type: 'mantegle-media';
  version: 1;
  /** Project media id (MediaEntry.id). */
  id: string;
  name: string;
  kind: 'video' | 'audio';
  duration: number;
  w: number;
  h: number;
  /** Absolute file the engine reads, or null while unknown / missing. */
  source: string | null;
  /** Absolute proxy path once generated (preferred for preview). */
  proxy: string | null;
}

interface DragItemLike {
  id: string;
  source: string | null;
  info: { w: number; h: number; duration: number } | null;
  assets: { proxy: { path: string } | null };
}

export function buildMediaDragPayload(item: DragItemLike, name: string): MediaDragPayload {
  const w = item.info?.w ?? 0;
  const h = item.info?.h ?? 0;
  return {
    type: 'mantegle-media',
    version: 1,
    id: item.id,
    name,
    kind: w > 0 && h > 0 ? 'video' : 'audio',
    duration: item.info?.duration ?? 0,
    w,
    h,
    source: item.source,
    proxy: item.assets.proxy?.path ?? null,
  };
}

interface DataTransferLike {
  types?:
    | readonly string[]
    | { contains?(t: string): boolean; length: number; [i: number]: string };
  setData(format: string, data: string): void;
  getData(format: string): string;
  effectAllowed?: string;
}

export function writeMediaDragPayload(dt: DataTransferLike, payload: MediaDragPayload): void {
  dt.setData(MEDIA_DRAG_MIME, JSON.stringify(payload));
  dt.setData('text/plain', payload.id);
  dt.effectAllowed = 'copyLink';
}

export function readMediaDragPayload(
  dt: Pick<DataTransferLike, 'getData'>,
): MediaDragPayload | null {
  try {
    const raw: unknown = JSON.parse(dt.getData(MEDIA_DRAG_MIME));
    if (typeof raw !== 'object' || raw === null) return null;
    const o = raw as Record<string, unknown>;
    return o['type'] === 'mantegle-media' && o['version'] === 1 && typeof o['id'] === 'string'
      ? (raw as MediaDragPayload)
      : null;
  } catch {
    return null;
  }
}

/** True for an internal media drag (so the bin does not treat it as an OS file drop). */
export function isMediaDrag(types: ArrayLike<string> | undefined): boolean {
  return Array.from(types ?? []).includes(MEDIA_DRAG_MIME);
}
