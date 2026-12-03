// Media Bin texts: the resources live in renderer/src/i18n/index.ts under the "media" key (English and Arabic).
import { useTranslation } from 'react-i18next';

export type MediaTextKey =
  | 'import'
  | 'grid'
  | 'list'
  | 'copy'
  | 'link'
  | 'importMode'
  | 'noProject'
  | 'empty'
  | 'dropHere'
  | 'pending'
  | 'ready'
  | 'error'
  | 'processing'
  | 'retry'
  | 'relink'
  | 'rename'
  | 'remove'
  | 'thumbnails'
  | 'waveform'
  | 'proxy'
  | 'duplicate'
  | 'skipped'
  | 'audioOnly';

/** Returns a translator for the Media Bin keys; it re-renders with the app language (i18n.language). */
export function useMediaText(): (key: MediaTextKey) => string {
  const { t } = useTranslation();
  return (key) => t(`media.${key}`);
}
