// The privileged media protocol: the renderer's way to local files when it is served over http.
// registerMediaScheme must run before the app is ready; installMediaProtocol after it.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { protocol } from 'electron';
import { MEDIA_SCHEME } from '../shared/mediaUrl';
import { mediaMime, serveMedia } from './mediaResponse';
import type { MediaFile, MediaOpener } from './mediaResponse';

export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

const openLocalFile: MediaOpener = async (path): Promise<MediaFile | null> => {
  try {
    const s = await stat(path);
    if (!s.isFile()) return null;
    return {
      size: s.size,
      mime: mediaMime(path),
      stream: (start, end) => createReadStream(path, { start, end }),
    };
  } catch {
    return null;
  }
};

export function installMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, (request) =>
    serveMedia(request.url, request.headers.get('range'), openLocalFile),
  );
}
