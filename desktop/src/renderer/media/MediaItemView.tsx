import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { AssetKind, MediaItem, MediaView } from '../store/mediaStore';
import { buildMediaDragPayload, writeMediaDragPayload } from './dragPayload';
import { useMediaText } from './useMediaText';
import { Waveform } from './Waveform';

export interface MediaItemViewProps {
  item: MediaItem;
  name: string;
  view: MediaView;
  onRename(name: string): void;
  onRemove(): void;
  onRetry(): void;
  onRelink(): void;
}

const KINDS: AssetKind[] = ['thumbnails', 'waveform', 'proxy'];

export function toFileUrl(p: string): string {
  const posix = p.replace(/\\/g, '/');
  return encodeURI(`file://${posix.startsWith('/') ? '' : '/'}${posix}`).replace(/#/g, '%23');
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function Thumb({ item }: { item: MediaItem }) {
  const t = useMediaText();
  const strip = item.assets.thumbnails;
  const box: CSSProperties = {
    width: 96,
    height: 54,
    flex: 'none',
    overflow: 'hidden',
    background: '#222',
    borderRadius: 3,
    display: 'grid',
    placeItems: 'center',
    fontSize: 11,
  };
  if (strip && strip.n > 0) {
    return (
      <div
        data-testid={`media-thumb-${item.id}`}
        style={{
          ...box,
          backgroundImage: `url("${toFileUrl(strip.path)}")`,
          backgroundSize: `${strip.n * 100}% 100%`,
          backgroundPosition: '0 0',
        }}
      />
    );
  }
  const audioOnly = item.info !== null && item.info.w === 0 && item.info.audio;
  return <div style={box}>{audioOnly ? t('audioOnly') : ''}</div>;
}

function Badge({ item }: { item: MediaItem }) {
  const t = useMediaText();
  const active = KINDS.filter((k) => item.tasks[k].status === 'running');
  let label = t(item.state);
  let state: string = item.state;
  if (item.state === 'ready' && active.length > 0) {
    const first = active[0] as AssetKind;
    const p = item.tasks[first].progress;
    label = `${t('processing')} ${t(first)}${p === null ? '' : ` ${Math.round(p * 100)}%`}`;
    state = 'processing';
  }
  return (
    <span data-testid={`media-badge-${item.id}`} data-badge={state} style={{ fontSize: 11 }}>
      {label}
    </span>
  );
}

export function MediaItemView(props: MediaItemViewProps) {
  const { item, name, view } = props;
  const t = useMediaText();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const failed = KINDS.filter((k) => item.tasks[k].status === 'error');
  const info = item.info;
  const meta =
    info === null
      ? ''
      : [
          info.w > 0 ? `${info.w}×${info.h}` : t('audioOnly'),
          info.fps > 0 ? `${Math.round(info.fps * 100) / 100} fps` : '',
          formatDuration(info.duration),
        ]
          .filter((x) => x !== '')
          .join(' · ');

  const commit = (): void => {
    setEditing(false);
    if (draft.trim() !== name) props.onRename(draft);
  };

  const box: CSSProperties =
    view === 'grid'
      ? { display: 'flex', flexDirection: 'column', gap: 4, width: 112, padding: 4 }
      : { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, padding: '2px 4px' };

  return (
    <li
      data-testid={`media-item-${item.id}`}
      data-state={item.state}
      draggable={item.state === 'ready'}
      onDragStart={(e) => writeMediaDragPayload(e.dataTransfer, buildMediaDragPayload(item, name))}
      style={{ ...box, listStyle: 'none' }}
    >
      <Thumb item={item} />
      <div style={{ minWidth: 0, flex: 1 }}>
        {editing ? (
          <input
            data-testid={`media-rename-input-${item.id}`}
            value={draft}
            dir="auto"
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setEditing(false);
            }}
          />
        ) : (
          <div
            data-testid={`media-name-${item.id}`}
            dir="auto"
            title={name}
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {name}
          </div>
        )}
        {meta !== '' && (
          <div data-testid={`media-meta-${item.id}`} style={{ fontSize: 11 }}>
            {meta}
          </div>
        )}
        <Badge item={item} />
        {item.assets.waveform && <Waveform id={item.id} peaks={item.assets.waveform.peaks} />}
        {item.state === 'error' && item.error && (
          <div data-testid={`media-error-${item.id}`} dir="auto" style={{ fontSize: 11 }}>
            {item.error.message}
          </div>
        )}
        {failed.map((k) => (
          <div key={k} data-testid={`media-task-error-${item.id}-${k}`} style={{ fontSize: 11 }}>
            {t(k)}: {item.tasks[k].error?.message}
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        {item.state === 'error' &&
          (item.source === null ? (
            <button type="button" data-testid={`media-relink-${item.id}`} onClick={props.onRelink}>
              {t('relink')}
            </button>
          ) : (
            <button type="button" data-testid={`media-retry-${item.id}`} onClick={props.onRetry}>
              {t('retry')}
            </button>
          ))}
        <button
          type="button"
          data-testid={`media-rename-${item.id}`}
          onClick={() => {
            setDraft(name);
            setEditing(true);
          }}
        >
          {t('rename')}
        </button>
        <button type="button" data-testid={`media-remove-${item.id}`} onClick={props.onRemove}>
          {t('remove')}
        </button>
      </div>
    </li>
  );
}
