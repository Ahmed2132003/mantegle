// AI tools panel (P34): auto-captions, auto-cut, reframe and zoom, each with run / progress / review / apply,
// capability gating for the optional dependencies, and a link to settings. Every apply is one undoable edit.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { MantegleApi, ProjectData } from '../../shared/ipc';
import { projectStore, selectProject, useProjectStore } from '../store';
import { resolveVideoSource } from '../preview/previewSupport';
import { reviewFromSuggestions, wordsDuration } from '../transcript/edlEdit';
import { captionsIo } from '../captions/captionsIo';
import { AI_TOOLS, applyTool, canRun, summarise } from './tools';
import type { AiToolId, Capabilities } from './tools';

export const AI_TOOLS_KEY = 'mantegle.aiTools';

/** Off by default: localStorage 'mantegle.aiTools' = '1'. */
export function isAiToolsEnabled(): boolean {
  try {
    return window.localStorage.getItem(AI_TOOLS_KEY) === '1';
  } catch {
    return false;
  }
}

export interface AiToolsPanelProps {
  project?: { job: Record<string, unknown>; folder: string | null; media?: { id: string; path: string; originalPath: string }[] };
  edit?: (recipe: (draft: ProjectData) => void) => void;
  rpc?: () => MantegleApi['rpc'] | undefined;
  caps?: Capabilities;
  /** Reads the words.json, which carries the clip duration the cut apply needs. */
  io?: { readText?: (path: string) => Promise<string> };
  onOpenSettings?: () => void;
  style?: CSSProperties;
}

interface ToolRun {
  status: 'idle' | 'running' | 'ready' | 'error';
  progress?: number;
  message?: string;
  result?: unknown;
  accepted?: boolean[];
}

const wordsPathOf = (job: Record<string, unknown> | null): string | null => {
  const caps = job?.['captions'];
  if (!Array.isArray(caps) || caps.length === 0) return null;
  const p = (caps[0] as Record<string, unknown> | null)?.['words_json'];
  return typeof p === 'string' && p !== '' ? p : null;
};

const durationOf = (job: Record<string, unknown> | null): number => {
  const v = job?.['_duration'];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
};

export function AiToolsPanel(props: AiToolsPanelProps = {}) {
  const { t } = useTranslation();
  const stored = useProjectStore(selectProject);
  const storedFolder = useProjectStore((s) => s.folder);
  const storedEdit = useProjectStore((s) => s.edit);
  const project = props.project ?? (stored ? { job: stored.job, folder: storedFolder, media: stored.media } : null);
  const edit = props.edit ?? storedEdit;
  const caps = props.caps ?? { whisper: false, opencv: false };
  const [runs, setRuns] = useState<Record<string, ToolRun>>({});
  const [wordsDurationSec, setWordsDurationSec] = useState(0);
  const io = props.io ?? captionsIo;

  const job = project?.job ?? null;
  const media = useMemo(() => (project ? resolveVideoSource(job?.['video'], project.folder ?? null, project.media ?? []) : null),
    [project, job]);
  const words = wordsPathOf(job);

  // The clip duration comes from the words.json when there is one: the EDL needs it to know what "everything" is.
  useEffect(() => {
    let alive = true;
    if (!words || !io.readText) return;
    io.readText(words)
      .then((text) => {
        if (alive) setWordsDurationSec(wordsDuration(text) ?? 0);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [words, io]);

  const setRun = (id: AiToolId, patch: Partial<ToolRun>): void =>
    setRuns((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { status: 'idle' }), ...patch } }));

  const run = useCallback(
    async (id: AiToolId): Promise<void> => {
      const gate = canRun(id, caps);
      if (!gate.ok) return;
      const rpc = props.rpc ? props.rpc() : window.mantegle?.rpc;
      if (!rpc) {
        setRun(id, { status: 'error', message: t('ai.noRpc') });
        return;
      }
      setRun(id, { status: 'running', progress: 0, message: undefined, result: undefined, accepted: undefined });
      try {
        let out;
        if (id === 'captions') {
          if (!media) throw new Error(t('ai.noVideo'));
          out = await rpc.invoke('transcribe', { media, language: 'auto', model: 'base' });
        } else if (id === 'cuts') {
          if (!media) throw new Error(t('ai.noVideo'));
          out = await rpc.invoke('suggest_cuts', { path: media, ...(words ? { words } : {}) });
        } else if (id === 'reframe') {
          if (!media) throw new Error(t('ai.noVideo'));
          out = await rpc.invoke('track_reframe', { path: media });
        } else {
          if (!media) throw new Error(t('ai.noVideo'));
          out = await rpc.invoke('suggest_zoom', { media, ...(words ? { words } : {}) });
        }
        if (!out.ok) {
          setRun(id, { status: 'error', message: out.error.message });
          return;
        }
        const accepted = id === 'cuts' ? reviewFromSuggestions(out.result).map(() => true) : undefined;
        setRun(id, { status: 'ready', progress: 100, result: out.result, accepted });
      } catch (e) {
        setRun(id, { status: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    },
    [caps, media, props, t, words],
  );

  const apply = (id: AiToolId): void => {
    const state = runs[id];
    if (!state?.result || !edit) return;
    const accepted =
      id === 'cuts'
        ? reviewFromSuggestions(state.result).filter((_r, i) => state.accepted?.[i] !== false)
            .map((r) => ({ start: r.cut.start, end: r.cut.end }))
        : undefined;
    edit((draft) => {
      const next = applyTool(draft.job as Record<string, unknown>, id, state.result,
                             { accepted, duration: durationOf(draft.job as Record<string, unknown>) || wordsDurationSec });
      draft.job = next as typeof draft.job;
    });
    setRun(id, { status: 'idle', result: undefined, accepted: undefined, progress: undefined });
  };

  const undo = (): void => {
    (props.edit ? null : projectStore.getState().undo());
  };

  const rowStyle: CSSProperties = { borderTop: '1px solid var(--color-border)', padding: '6px 0' };

  return (
    <section data-testid="ai-tools-panel" style={{ padding: 8, ...props.style }}>
      <header style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <strong>{t('ai.title')}</strong>
        <span style={{ flex: 1 }} />
        <button type="button" data-testid="ai-undo" onClick={undo} disabled={props.edit !== undefined}>
          {t('ai.undo')}
        </button>
        <button type="button" data-testid="ai-settings" onClick={() => props.onOpenSettings?.()}>
          {t('ai.settings')}
        </button>
      </header>

      {AI_TOOLS.map((tool) => {
        const gate = canRun(tool.id, caps);
        const state = runs[tool.id] ?? { status: 'idle' as const };
        const summary = state.result ? summarise(tool.id, state.result) : null;
        return (
          <div key={tool.id} style={rowStyle} data-testid={`ai-tool-${tool.id}`}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ width: 110, fontSize: 12 }}>{t(`ai.tool.${tool.id}`)}</span>
              <button
                type="button"
                data-testid={`ai-run-${tool.id}`}
                onClick={() => void run(tool.id)}
                disabled={!gate.ok || state.status === 'running'}
                title={gate.ok ? undefined : t(gate.reason ?? 'ai.blocked')}
              >
                {state.status === 'running' ? t('ai.running') : t('ai.run')}
              </button>
              {!gate.ok && (
                <span data-testid={`ai-gate-${tool.id}`} style={{ fontSize: 11, opacity: 0.8 }}>
                  {t(gate.reason ?? 'ai.blocked')}
                </span>
              )}
              {state.status === 'error' && (
                <span data-testid={`ai-error-${tool.id}`} role="alert" style={{ fontSize: 11 }}>
                  {state.message}
                </span>
              )}
              {summary && (
                <>
                  <span data-testid={`ai-summary-${tool.id}`} style={{ fontSize: 11, opacity: 0.85 }}>
                    {summary.rows.join(' · ')}
                  </span>
                  <span style={{ flex: 1 }} />
                  <button type="button" data-testid={`ai-apply-${tool.id}`} onClick={() => apply(tool.id)}>
                    {tool.review === 'accept' ? t('ai.acceptAll') : t('ai.apply')}
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
