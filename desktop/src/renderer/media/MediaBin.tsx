import { useEffect, useState } from 'react';
import type { DragEvent } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';
import { mediaStore as defaultMedia, projectStore as defaultProject } from '../store';
import { displayName, blankItem } from '../store/mediaStore';
import type { MediaBinState } from '../store/mediaStore';
import { selectProject } from '../store/projectStore';
import type { ProjectState } from '../store/projectStore';
import { isMediaDrag } from './dragPayload';
import { MediaItemView } from './MediaItemView';
import { useMediaText } from './useMediaText';

export interface MediaBinProps {
  /** Override the app-wide stores (tests). */
  projectStore?: StoreApi<ProjectState>;
  mediaStore?: StoreApi<MediaBinState>;
}

export function MediaBin({
  projectStore = defaultProject,
  mediaStore = defaultMedia,
}: MediaBinProps) {
  const t = useMediaText();
  const project = useStore(projectStore, selectProject);
  const items = useStore(mediaStore, (s) => s.items);
  const view = useStore(mediaStore, (s) => s.view);
  const mode = useStore(mediaStore, (s) => s.importMode);
  const notices = useStore(mediaStore, (s) => s.notices);
  const lastError = useStore(mediaStore, (s) => s.lastError);
  const [over, setOver] = useState(false);

  useEffect(() => {
    mediaStore.getState().sync();
  }, [mediaStore]);

  const ms = mediaStore.getState();
  const entries = project?.media ?? [];

  const onDrop = (e: DragEvent): void => {
    setOver(false);
    if (isMediaDrag(e.dataTransfer.types)) return;
    e.preventDefault();
    const toPath = window.mantegleProject?.pathForFile;
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => (toPath ? toPath(f) : ''))
      .filter((p) => p !== '');
    if (paths.length > 0) void ms.importFiles(paths);
  };

  return (
    <div
      data-testid="media-bin"
      data-view={view}
      onDragOver={(e) => {
        if (isMediaDrag(e.dataTransfer.types)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      style={{ padding: '4px 8px', outline: over ? '2px dashed currentColor' : 'none' }}
    >
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          type="button"
          data-testid="media-import"
          disabled={project === null}
          onClick={() => void ms.importFiles()}
        >
          {t('import')}
        </button>
        <select
          data-testid="media-import-mode"
          aria-label={t('importMode')}
          value={mode}
          onChange={(e) => ms.setImportMode(e.target.value === 'copy' ? 'copy' : 'link')}
        >
          <option value="link">{t('link')}</option>
          <option value="copy">{t('copy')}</option>
        </select>
        <button
          type="button"
          data-testid="media-view-grid"
          aria-pressed={view === 'grid'}
          onClick={() => ms.setView('grid')}
        >
          {t('grid')}
        </button>
        <button
          type="button"
          data-testid="media-view-list"
          aria-pressed={view === 'list'}
          onClick={() => ms.setView('list')}
        >
          {t('list')}
        </button>
      </div>
      {over && <div data-testid="media-drop-hint">{t('dropHere')}</div>}
      {lastError && (
        <div data-testid="media-last-error" dir="auto" role="alert">
          {lastError.message}
        </div>
      )}
      {notices.length > 0 && (
        <ul
          data-testid="media-notices"
          style={{ margin: 0, padding: 0, listStyle: 'none', fontSize: 11 }}
        >
          {notices.map((n) => (
            <li key={`${n.path}:${n.code}`} dir="auto">
              {t('skipped')}: {n.path} ({n.code === 'DUPLICATE' ? t('duplicate') : n.message})
            </li>
          ))}
        </ul>
      )}
      {project === null ? (
        <div data-testid="media-no-project">{t('noProject')}</div>
      ) : entries.length === 0 ? (
        <div data-testid="media-empty">{t('empty')}</div>
      ) : (
        <ul
          data-testid="media-list"
          style={{
            margin: 0,
            padding: 0,
            display: view === 'grid' ? 'flex' : 'block',
            flexWrap: 'wrap',
            gap: 4,
          }}
        >
          {entries.map((entry) => (
            <MediaItemView
              key={entry.id}
              item={items[entry.id] ?? blankItem(entry.id, null, 0)}
              name={displayName(project, entry)}
              view={view}
              onRename={(n) => ms.rename(entry.id, n)}
              onRemove={() => ms.remove(entry.id)}
              onRetry={() => void ms.retry(entry.id)}
              onRelink={() => void ms.relink(entry.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
