// Answers mantlegle-media: requests with the bytes of one local file.
// Kept free of electron imports so the range handling can be tested in plain vitest.
import { Readable } from 'node:stream';
import { extname } from 'node:path';
import { decodeMediaUrl } from '../shared/mediaUrl';

export interface MediaFile {
  size: number;
  mime: string;
  /** Bytes [start, end], both inclusive. */
  stream(start: number, end: number): Readable;
}

export type MediaOpener = (path: string) => Promise<MediaFile | null>;

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
};

export const mediaMime = (path: string): string =>
  MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';

export interface ByteRange {
  start: number;
  end: number;
}

/**
 * The single range a request asks for: null when it asks for none, 'invalid' when the header is
 * unreadable or asks for bytes past the end (the caller answers 416).
 */
export function parseRange(
  header: string | null | undefined,
  size: number,
): ByteRange | null | 'invalid' {
  if (header === null || header === undefined || header === '') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const [, rawStart, rawEnd] = m;
  if (rawStart === '' && rawEnd === '') return 'invalid';
  let start: number;
  let end: number;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid';
  if (start > end || start >= size) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

const streamBody = (stream: Readable): ReadableStream =>
  Readable.toWeb(stream) as unknown as ReadableStream;

/** Serve one mantlegle-media: URL. Range requests are answered with 206 so video can seek. */
export async function serveMedia(
  url: string,
  rangeHeader: string | null,
  open: MediaOpener,
): Promise<Response> {
  const path = decodeMediaUrl(url);
  if (path === null) return new Response(null, { status: 400, headers: CORS });
  const file = await open(path);
  if (file === null) return new Response(null, { status: 404, headers: CORS });
  const headers = { ...CORS, 'Content-Type': file.mime, 'Accept-Ranges': 'bytes' };
  if (file.size === 0) {
    return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': '0' } });
  }
  const range = parseRange(rangeHeader, file.size);
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${file.size}` },
    });
  }
  if (range === null) {
    return new Response(streamBody(file.stream(0, file.size - 1)), {
      status: 200,
      headers: { ...headers, 'Content-Length': String(file.size) },
    });
  }
  const length = range.end - range.start + 1;
  return new Response(streamBody(file.stream(range.start, range.end)), {
    status: 206,
    headers: {
      ...headers,
      'Content-Length': String(length),
      'Content-Range': `bytes ${range.start}-${range.end}/${file.size}`,
    },
  });
}
