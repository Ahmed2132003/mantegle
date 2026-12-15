// Media URLs for the renderer.
//
// A page loaded from file: can load file: media directly. A page served over http (the Vite dev
// server, `npm run dev`) cannot: Chromium refuses a file: subresource on an http origin, whatever
// the page's CSP says. So the main process registers the mantlegle-media: protocol and serves the
// file itself, and the renderer asks for that URL whenever it was not loaded from file:.
export const MEDIA_SCHEME = 'mantlegle-media';
export const MEDIA_HOST = 'media';

const DRIVE = /^[A-Za-z]:$/;
const DRIVE_PATH = /^[A-Za-z]:\//;

/** file:// URL for an absolute path (the packaged app's path, unchanged since P18B). */
export function fileUrl(path: string): string {
  const encoded = path
    .replace(/\\/g, '/')
    .split('/')
    .map((p, i) => (i === 0 && DRIVE.test(p) ? p : encodeURIComponent(p)))
    .join('/');
  if (encoded.startsWith('//')) return `file:${encoded}`;
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

/**
 * mantlegle-media://media/<path> for an absolute local path, or null when the path is not one
 * (relative, empty, or a UNC share, which stays on file:).
 */
export function encodeMediaUrl(path: string): string | null {
  if (typeof path !== 'string' || path === '') return null;
  const posix = path.replace(/\\/g, '/');
  if (posix.startsWith('//')) return null; // UNC: no drive letter to anchor on
  const drive = DRIVE_PATH.test(posix);
  if (!drive && !posix.startsWith('/')) return null;
  const rel = drive ? posix : posix.replace(/^\/+/, '');
  const encoded = rel
    .split('/')
    .map((seg) => (DRIVE.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return `${MEDIA_SCHEME}://${MEDIA_HOST}/${encoded}`;
}

/** The absolute path behind a mantlegle-media: URL, or null for anything else. */
export function decodeMediaUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${MEDIA_SCHEME}:` || parsed.hostname !== MEDIA_HOST) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  if (rel === '') return null;
  return DRIVE_PATH.test(rel) ? rel : `/${rel}`;
}

/**
 * The URL the renderer should use for a local media path on a page loaded over `protocol`.
 * http/https pages go through the media protocol; everything else keeps file:.
 */
export function mediaUrlFor(path: string, protocol: string): string {
  if (protocol === 'http:' || protocol === 'https:') {
    const media = encodeMediaUrl(path);
    if (media !== null) return media;
  }
  return fileUrl(path);
}
