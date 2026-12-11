// Transcript panel (P30): word-level selection, delete-to-EDL (undoable through the project store),
// and the suggested-cuts review list. Every project change is one history step, like the captions panel.
// OFF unless enabled: see isTranscriptEnabled().
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { Draft } from 'immer';
import type { MantegleApi, ProjectData } from '../../shared/ipc';
import { selectProject, useProjectStore } from '../store';
import { captionsIo } from '../captions/captionsIo';
import {
  acceptedRemovals,
  addRemoval,
  addRemovals,
  edlValue,
  parseWords,
  readSegments,
  removalsToSegments,
  reviewFromSuggestions,
  segmentsToRemovals,
  selectionRemoval,
  wordsDuration,
} from './edlEdit';
import type { Removal, ReviewItem, TranscriptWord } from './edlEdit';

export const TRANSCRIPT_KEY = 'mantegle.transcript';

/** Off by default: localStorage 'mantegle.transcript' = '1'. */
export function isTranscriptEnabled(): boolean {
  try {
    return window.localStorage.getItem(TRANSCRIPT_KEY) === '1';
  } catch {
    return false;
  }
}

export interface TranscriptIo {
  readText?: (path: string) => Promise<string>;
}

export interface TranscriptProject {
  job: Record<string, unknown>;
  folder: string | null;
}

export interface TranscriptPanelProps {
  project?: TranscriptProject;
  edit?: (recipe: (draft: Draft<ProjectData>) => void) => void;
  io?: TranscriptIo;
  rpc?: () => MantegleApi['rpc'] | undefined;
  /** Jump the preview to a source time (the review list's "jump"). */
  onJump?: (sourceSeconds: number) => void;
  style?: CSSProperties;
}

const fmt = (t: number): string => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
};

const wordsPathOf = (job: Record<string, unknown> | null): string | null => {
  const caps = job?.['captions'];
  if (!Array.isArray(caps) || caps.length === 0) return null;
  const stream = caps[0] as Record<string, unknown> | null;
  const p = stream?.['words_json'];
  return typeof p === 'string' && p !== '' ? p : null;
};

const mediaPathOf = (project: TranscriptProject | null): string | null => {
  const v = project?.job?.['video'];
  if (typeof v !== 'string' || v === '') return null;
  if (/^([A-Za-z]:[\\/]|[\\/])/.test(v)) return v;
  return project?.folder ? `${project.folder}/${v}` : v;
};

export function TranscriptPanel(props: TranscriptPanelProps = {}) {
  const { t } = useTranslation();
  const stored = useProjectStore(selectProject);
  const storedFolder = useProjectStore((s) => s.folder);
  const storedEdit = useProjectStore((s) => s.edit);
  const project: TranscriptProject | null = props.project ?? (stored ? { job: stored.job, folder: storedFolder } : null);
  const edit = props.edit ?? storedEdit;
  const io = props.io ?? captionsIo;
  const job = project?.job ?? null;
  const wordsPath = wordsPathOf(job);

  const [raw, setRaw] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [review, setReview] = useState<ReviewItem[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setError(null);
    setRaw(null);
    setReview(null);
    if (!wordsPath || !io.readText) return;
    io.readText(wordsPath)
      .then((text) => {
        if (alive) setRaw(text);
      })
      .catch((e: Error) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [wordsPath, io]);

  const words: TranscriptWord[] = useMemo(() => parseWords(raw), [raw]);
  const segments = useMemo(() => readSegments(job), [job]);
  const duration = useMemo(() => {
    const declared = wordsDuration(raw);
    if (declared !== null) return declared;
    const last = words.length > 0 ? words[words.length - 1].end : 0;
    const segs = segments ?? [];
    const kept = segs.reduce((sum, s) => sum + (s.src_out - s.src_in), 0);
    return Math.max(last, kept);
  }, [raw, words, segments]);

  const cuts: Removal[] = useMemo(
    () => (segments ? segmentsToRemovals(segments, duration) : []),
    [segments, duration],
  );

  /** One undoable edit: write the kept ranges, or drop the key when nothing is cut. */
  const writeSegments = useCallback(
    (next: ReturnType<typeof removalsToSegments>) => {
      if (!edit) return;
      edit((draft) => {
        const value = edlValue(next);
        if (value) draft.job['edl'] = value;
        else delete draft.job['edl'];
      });
    },
    [edit],
  );

  const deleteSelection = (): void => {
    if (anchor === null || focus === null) return;
    const removal = selectionRemoval(words, anchor, focus);
    if (!removal) return;
    writeSegments(addRemoval(segments, duration, removal));
    setAnchor(null);
    setFocus(null);
  };

  const restoreCut = (cut: Removal): void => {
    const rest = cuts.filter((c) => !(c.start === cut.start && c.end === cut.end));
    writeSegments(removalsToSegments(duration, rest));
  };

  const clearCuts = (): void => {
    if (!edit) return;
    edit((draft) => {
      delete draft.job['edl'];
    });
  };

  const suggest = async (): Promise<void> => {
    const rpc = props.rpc ? props.rpc() : window.mantegle?.rpc;
    const media = mediaPathOf(project);
    setError(null);
    if (!rpc) {
      setError(t('transcript.noRpc'));
      return;
    }
    if (!media) {
      setError(t('transcript.noVideo'));
      return;
    }
    setBusy(true);
    try {
      const out = await rpc.invoke('suggest_cuts', {
        path: media,
        ...(wordsPath ? { words: wordsPath } : {}),
        ...(project?.folder ? { cache_dir: `${project.folder}/cache` } : {}),
      });
      if (!out.ok) {
        setError(out.error.message);
        return;
      }
      setReview(reviewFromSuggestions(out.result));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const acceptAll = (): void => {
    if (!review) return;
    const all = review.map((r) => ({ ...r, accepted: true }));
    writeSegments(addRemovals(segments, duration, acceptedRemovals(all)));
    setReview(all);
  };

  const acceptOne = (index: number, accepted: boolean): void => {
    if (!review) return;
    const next = review.map((r, n) => (n === index ? { ...r, accepted } : r));
    setReview(next);
    if (accepted) writeSegments(addRemoval(segments, duration, review[index].cut));
  };

  const selected = (n: number): boolean => {
    if (anchor === null || focus === null) return false;
    const a = Math.min(anchor, focus);
    const b = Math.max(anchor, focus);
    return n >= a && n <= b;
  };

  const pick = (n: number, shift: boolean): void => {
    if (anchor === null || !shift) {
      setAnchor(n);
      setFocus(n);
      return;
    }
    setFocus(n);
  };

  const hasSelection = anchor !== null && focus !== null;

  return (
    <section
      data-testid="transcript-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, ...props.style }}
    >
      <header style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong>{t('transcript.title')}</strong>
        <span style={{ opacity: 0.7 }}>{t('transcript.cuts', { count: cuts.length })}</span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={deleteSelection} disabled={!hasSelection}>
          {t('transcript.deleteSelection')}
        </button>
        <button type="button" onClick={() => void suggest()} disabled={busy || !wordsPath}>
          {t('transcript.suggest')}
        </button>
        <button type="button" onClick={clearCuts} disabled={cuts.length === 0}>
          {t('transcript.clear')}
        </button>
      </header>

      {!wordsPath && <p>{t('transcript.needsTranscript')}</p>}
      {error !== null && <p role="alert">{error}</p>}

      {words.length > 0 && (
        <div
          data-testid="transcript-words"
          dir="auto"
          style={{ lineHeight: 1.9, maxHeight: 220, overflowY: 'auto', userSelect: 'none' }}
        >
          {words.map((w, n) => (
            <span
              key={`${n}-${w.start}`}
              data-testid={`word-${n}`}
              role="button"
              tabIndex={0}
              aria-pressed={selected(n)}
              title={fmt(w.start)}
              onClick={(e) => pick(n, e.shiftKey)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') pick(n, e.shiftKey);
              }}
              style={{
                cursor: 'pointer',
                padding: '0 2px',
                borderRadius: 3,
                background: selected(n) ? 'var(--color-accent, #2d6cdf)' : 'transparent',
                color: selected(n) ? '#fff' : undefined,
              }}
            >
              {w.text}{' '}
            </span>
          ))}
        </div>
      )}

      {cuts.length > 0 && (
        <ul data-testid="transcript-cuts" style={{ margin: 0, paddingInlineStart: 18 }}>
          {cuts.map((c) => (
            <li key={`${c.start}-${c.end}`}>
              {fmt(c.start)} → {fmt(c.end)}{' '}
              <button type="button" onClick={() => restoreCut(c)}>
                {t('transcript.restore')}
              </button>{' '}
              <button type="button" onClick={() => props.onJump?.(c.start)}>
                {t('transcript.jump')}
              </button>
            </li>
          ))}
        </ul>
      )}

      {review !== null && (
        <div data-testid="transcript-review">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <strong>{t('transcript.reviewTitle')}</strong>
            <span style={{ opacity: 0.7 }}>{t('transcript.reviewCount', { count: review.length })}</span>
            <span style={{ flex: 1 }} />
            <button type="button" onClick={acceptAll} disabled={review.length === 0}>
              {t('transcript.acceptAll')}
            </button>
          </div>
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>
            {review.map((r, n) => (
              <li key={`${r.cut.start}-${r.cut.end}-${n}`} data-testid={`review-${n}`}>
                {fmt(r.cut.start)} → {fmt(r.cut.end)} · {r.cut.reason}
                {r.cut.detail ? ` · ${r.cut.detail}` : ''}{' '}
                <button type="button" onClick={() => acceptOne(n, !r.accepted)} aria-pressed={r.accepted}>
                  {r.accepted ? t('transcript.reject') : t('transcript.accept')}
                </button>{' '}
                <button type="button" onClick={() => props.onJump?.(r.cut.start)}>
                  {t('transcript.jump')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
