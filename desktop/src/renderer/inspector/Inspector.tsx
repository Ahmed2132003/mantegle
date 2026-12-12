import { resolveProjectBroll } from '../../shared/projectBroll';
import { resolveProjectLuts } from '../../shared/projectLuts';
// Inspector (P44): the panels for a selected clip (transitions, speed, colour) or a selected item (keyframes), plus the
// preview banner that says whether the live preview shows the edit and offers an accurate frame from the engine.
//
// `Inspector` is the presentation half: it reads the job it is given, and every change leaves as ONE cfg command through
// onCommand (the app passes projectStore.edit, so each change is one undo step). `InspectorConnected` wires it to the project
// store, the file picker (for a LUT) and the engine's still renderer.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { selectProject, projectStore, selectionStore, useProjectStore } from '../store';
import type { SelectionTarget } from '../store/selectionStore';
import type { Timeline } from '../../engine-ts/timeline';
import type { ProjectState } from '../store';
import { createStillRequester } from '../preview/previewSupport';
import type { StillState } from '../preview/previewSupport';
import { ColourPanel } from './ColourPanel';
import { KeyframeEditor } from './KeyframeEditor';
import { SpeedControls } from './SpeedControls';
import { TransitionPicker } from './TransitionPicker';
import { findClip, findItem, itemDuration, itemsFor, ITEM_KINDS, setColour, setKeyframes, setLut, setSpeed, setStabilise, setTransition } from './inspectorCommands';
import type { InspectorCommand, InspectorHost, ItemKind, SpeedPatch } from './inspectorCommands';
import { PREVIEW_NOTES, clipStart, transitionMidpoint } from './previewFlags';
import type { InspectorEdit } from './previewFlags';
import { cleanTracks } from './keyframes';
import type { KeyTracks } from './keyframes';

/** The selection lives in the selection store (P44B), so the timeline and the inspector agree on it. */
export type InspectorTarget = SelectionTarget;

type Tab = 'transitions' | 'speed' | 'colour' | 'keyframes';
/** Which grade the colour panel edits: this clip's, or the job-level one on the finished frame (P41 has both). */
export type GradeScope = 'clip' | 'global';

const TAB_EDITS: Readonly<Record<Tab, readonly InspectorEdit[]>> = {
  transitions: ['transition'],
  speed: ['speed', 'freeze', 'ramp', 'reverse'],
  colour: ['colour', 'lut'],
  keyframes: ['keyframes'],
};

export interface StillView {
  status: 'idle' | 'loading' | 'ready' | 'error';
  url?: string;
  message?: string;
}

export type StabilisationStatus = 'checking' | 'available' | 'filtersMissing' | 'ffmpegMissing' | 'unknown';

export interface InspectorProps {
  job: Record<string, unknown> | null;
  target: InspectorTarget;
  onCommand(cmd: InspectorCommand): void;
  /** Asks the engine for an accurate frame at this timeline second; absent = the button is disabled. */
  onAccurateFrame?(t: number): void;
  /** Opens the LUT file picker (the connected wrapper imports the chosen path into this grade). */
  onPickLut?(scope: GradeScope): void;
  still?: StillView;
  /** A rejected LUT import, shown under the colour panel. */
  lutError?: string | null;
  stabilisationStatus?: StabilisationStatus;
  retryStabilisation?(): void;
}

const asHost = (job: Record<string, unknown> | null): InspectorHost['job'] | null =>
  job === null ? null : (job as unknown as InspectorHost['job']);

export function Inspector({
  job,
  target,
  onCommand,
  onAccurateFrame,
  onPickLut,
  still,
  lutError,
  stabilisationStatus = 'unknown',
  retryStabilisation,
}: InspectorProps) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<Tab | null>(null);
  const [gradeScope, setGradeScope] = useState<GradeScope>('clip');
  const [side, setSide] = useState<'in' | 'out'>('out');
  const host = asHost(job);

  const selectedClip = useMemo(() => {
    if (!host || target?.kind !== 'clip') return null;
    try {
      return findClip(host, target.clipId);
    } catch {
      return null;
    }
  }, [host, target]);
  const clip = selectedClip?.clip;
  const videoClip = host?.timeline?.tracks.find((track) => track.id === selectedClip?.trackId)?.kind === 'video';

  const item = useMemo(() => {
    if (!host || target?.kind !== 'item') return null;
    try { return findItem(host, target.itemKind, target.index); } catch { return null; }
  }, [host, target]);

  if (!job) {
    return <div data-testid="inspector">{t('inspector.noProject')}</div>;
  }
  if (!target || (target.kind === 'clip' && !clip) || (target.kind === 'item' && !item)) {
    return <div data-testid="inspector">{t('inspector.noSelection')}</div>;
  }

  const tabs: Tab[] = target.kind === 'clip' ? ['transitions', 'speed', 'colour'] : ['keyframes'];
  // The first tab of the target's kind is the default, so a freshly selected item never flashes a clip panel (or its note).
  const tab: Tab = picked !== null && tabs.includes(picked) ? picked : tabs[0];
  const globalColour = (job as { colour?: Record<string, unknown> }).colour;
  const edits = TAB_EDITS[tab];
  const approximated = edits.filter((e) => PREVIEW_NOTES[e].approximated);
  const timeline = ((job as unknown as InspectorHost)['timeline'] ?? null) as Timeline | null;
  const frameTime =
    target.kind === 'clip'
      ? ((tab === 'transitions' ? transitionMidpoint(timeline, target.clipId, side) : null)
         ?? clipStart(timeline, target.clipId) ?? 0)
      : Number(item?.['start'] ?? 0);

  return (
    <div data-testid="inspector">
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        {tabs.map((name) => (
          <button
            key={name}
            type="button"
            data-testid={`inspector-tab-${name}`}
            aria-pressed={tab === name}
            style={{ fontWeight: tab === name ? 700 : 400 }}
            onClick={() => setPicked(name)}
          >
            {t(`inspector.tab_${name}`)}
          </button>
        ))}
      </div>

      <div data-testid="inspector-preview-note" style={{ margin: '6px 0', opacity: 0.85 }}>
        {approximated.length > 0 ? (
          <>
            <div>{t('inspector.preview.approximated')}</div>
            <div style={{ opacity: 0.8 }}>{t(PREVIEW_NOTES[approximated[0]].noteKey)}</div>
          </>
        ) : (
          <div>{t(PREVIEW_NOTES[edits[0]].noteKey)}</div>
        )}
        <button
          type="button"
          data-testid="inspector-accurate-frame"
          disabled={!onAccurateFrame}
          title={onAccurateFrame ? undefined : t('inspector.preview.noEngine')}
          onClick={() => onAccurateFrame?.(frameTime)}
        >
          {t('inspector.preview.accurate')}
        </button>
        {still && still.status === 'ready' && still.url ? (
          <img
            data-testid="inspector-accurate-image"
            src={still.url}
            alt={t('inspector.preview.accurateAlt', { t: frameTime.toFixed(2) })}
            style={{ display: 'block', maxWidth: '100%', marginTop: 4 }}
          />
        ) : null}
        {still && still.status === 'loading' ? <div>{t('inspector.preview.loading')}</div> : null}
        {still && still.status === 'error' ? (
          <div data-testid="inspector-accurate-error">{still.message ?? t('inspector.preview.failed')}</div>
        ) : null}
      </div>

      {target.kind === 'clip' && clip && tab === 'transitions' ? (
        <TransitionPicker
          side={side}
          type={clip.transitions?.[side]?.type ?? null}
          duration={clip.transitions?.[side]?.duration ?? 0}
          onSide={setSide}
          onChange={(type, duration) =>
            onCommand(setTransition(target.clipId, side, type, duration))
          }
        />
      ) : null}

      {target.kind === 'clip' && clip && tab === 'speed' ? (
        <>
        <SpeedControls
          speed={clip.speed ?? 1}
          pitch={clip.pitch ?? 'preserve'}
          reverse={clip.reverse === true}
          freeze={clip.freeze ?? null}
          ramp={clip.ramp ?? null}
          sourceIn={clip.in}
          sourceOut={clip.out}
          onChange={(patch: SpeedPatch) => onCommand(setSpeed(target.clipId, patch))}
        />
        {videoClip && <fieldset style={{ marginTop: 8 }}>
          <legend>{t('inspector.stabilise.legend')}</legend>
          <label>
            <input type="checkbox" data-testid="inspector-stabilise" checked={clip.stabilise === true}
              aria-describedby="inspector-stabilise-status"
              disabled={stabilisationStatus !== 'available' && !clip.stabilise}
              onChange={(e) => onCommand(setStabilise(target.clipId, e.target.checked))} />
            {t('inspector.stabilise.toggle')}
          </label>
          <div id="inspector-stabilise-status" role="status">
            {t(`inspector.stabilise.${stabilisationStatus}`)}
            {clip.stabilise && ['filtersMissing', 'ffmpegMissing'].includes(stabilisationStatus)
              ? ` ${t('inspector.stabilise.kept')}` : ''}
          </div>
          {retryStabilisation && stabilisationStatus === 'unknown' && <button type="button" onClick={retryStabilisation}>
            {t('inspector.stabilise.retry')}
          </button>}
        </fieldset>}
        </>
      ) : null}

      {target.kind === 'clip' && clip && tab === 'colour' ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
            <label htmlFor="grade-scope">{t('inspector.colour.grade')}</label>
            <select
              id="grade-scope"
              data-testid="inspector-colour-scope"
              value={gradeScope}
              onChange={(e) => setGradeScope(e.target.value as GradeScope)}
            >
              <option value="clip">{t('inspector.colour.scopeClip')}</option>
              <option value="global">{t('inspector.colour.scopeGlobal')}</option>
            </select>
          </div>
          <ColourPanel
            colour={gradeScope === 'global' ? globalColour : clip.colour}
            scope={gradeScope}
            onChange={(patch) =>
              onCommand(setColour(gradeScope === 'global' ? 'global' : { clipId: target.clipId }, patch))
            }
            onImportLut={() => onPickLut?.(gradeScope)}
          />
          {lutError ? (
            <div data-testid="inspector-lut-error" style={{ marginTop: 4 }}>
              {lutError}
            </div>
          ) : null}
        </>
      ) : null}

      {target.kind === 'item' && item && tab === 'keyframes' ? (
        <KeyframeEditor
          tracks={safeTracks(item['keyframes'])}
          duration={itemDuration(host!, target.itemKind, item)}
          onChange={(tracks) => onCommand(setKeyframes(target.itemKind, target.index, tracks ?? {}))}
        />
      ) : null}

      {target.kind === 'clip' ? null : (
        <div style={{ opacity: 0.6, marginTop: 4 }}>{t('inspector.keyframes.localHint')}</div>
      )}
    </div>
  );
}

function safeTracks(raw: unknown): KeyTracks {
  try {
    return cleanTracks(raw);
  } catch {
    return {};
  }
}

// ---- the app wiring --------------------------------------------------------------------------------------------------------

const targetValue = (target: InspectorTarget): string => {
  if (!target) return '';
  if (target.kind === 'clip') return `clip:${target.clipId}`;
  return `item:${target.itemKind}:${target.index}`;
};

const parseTarget = (value: string): InspectorTarget => {
  if (value.startsWith('clip:')) return { kind: 'clip', clipId: value.slice(5) };
  if (value.startsWith('item:')) {
    const [, itemKind, index] = value.split(':');
    if (ITEM_KINDS.includes(itemKind as ItemKind))
      return { kind: 'item', itemKind: itemKind as ItemKind, index: Number(index) };
  }
  return null;
};

/** The app's inspector: the project's job, the selection, the LUT picker and the engine's accurate frame. */
export function InspectorConnected() {
  const { t } = useTranslation();
  const project = useProjectStore((s: ProjectState) => selectProject(s));
  const folder = useProjectStore((s: ProjectState) => s.folder);
  const [still, setStill] = useState<StillView>({ status: 'idle' });
  const [lutError, setLutError] = useState<string | null>(null);
  const [stabilisationStatus, setStabilisationStatus] = useState<StabilisationStatus>('checking');
  const [probeAttempt, setProbeAttempt] = useState(0);
  const requester = useRef<ReturnType<typeof createStillRequester> | null>(null);
  if (requester.current === null) {
    requester.current = createStillRequester({
      rpc: () => window.mantegle?.rpc,
      onChange: (s: StillState) =>
        setStill(
          s.status === 'ready'
            ? { status: 'ready', url: s.url }
            : s.status === 'error'
              ? { status: 'error', message: s.message }
              : s.status === 'loading'
                ? { status: 'loading' }
                : { status: 'idle' },
        ),
    });
  }

  const job = project?.job ?? null;
  // The timeline owns the selection (P44B) and the inspector follows it. The item list stays as the way to reach a text or an
  // element, because the clip timeline does not select those.
  const target = useStore(selectionStore, (s) => s.target) as InspectorTarget;
  const isClipSelected = target?.kind === 'clip';
  useEffect(() => {
    if (!isClipSelected) return;
    let active = true;
    setStabilisationStatus('checking');
    const check = async () => {
      const result = await window.mantegle?.rpc.invoke('probe_stabilisation');
      if (!active) return;
      if (!result?.ok || typeof result.result?.available !== 'boolean') setStabilisationStatus('unknown');
      else setStabilisationStatus(result.result.available ? 'available'
        : result.result.reason === 'ffmpeg_missing' ? 'ffmpegMissing' : 'filtersMissing');
    };
    void check().catch(() => { if (active) setStabilisationStatus('unknown'); });
    return () => { active = false; };
  }, [isClipSelected, probeAttempt]);
  const options = useMemo(() => buildOptions(job), [job]);
  const setTarget = (next: InspectorTarget): void => selectionStore.getState().setTarget(next);

  const onCommand = useCallback((cmd: InspectorCommand) => {
    projectStore.getState().edit(cmd.recipe, { label: cmd.label, mergeKey: cmd.mergeKey });
  }, []);

  const onPickLut = useCallback((scope: GradeScope = 'clip') => {
    const run = async (): Promise<void> => {
      const api = window.mantegleProject;
      if (!api || !folder || target?.kind !== 'clip') {
        setLutError(t('inspector.colour.lutNoPicker'));
        return;
      }
      const selectedTarget = target;
      try {
        const out = await api.invoke('importLut', { folder });
        if (projectStore.getState().folder !== folder || selectionStore.getState().target !== selectedTarget) return;
        if (!out.ok) {
          setLutError(out.error.message);
          return;
        }
        if (!out.result) return;
        setLutError(null);
        onCommand(setLut(scope === 'global' ? 'global' : { clipId: selectedTarget.clipId }, out.result.path));
      } catch (error) {
        if (projectStore.getState().folder === folder && selectionStore.getState().target === selectedTarget) {
          setLutError(error instanceof Error ? error.message : t('inspector.colour.lutBadFile'));
        }
      }
    };
    void run();
  }, [target, folder, onCommand, t]);

  const onAccurateFrame = useCallback(
    (time: number) => {
      const cacheDir = folder ? `${folder}/cache` : '';
      if (!job || cacheDir === '') return;
      void requester.current?.request(resolveProjectBroll(resolveProjectLuts(job, folder), folder), time, cacheDir);
    },
    [job, folder],
  );

  return (
    <div data-testid="inspector-connected">
      {options.length > 0 ? (
        <select
          data-testid="inspector-target"
          aria-label={t('inspector.itemPick')}
          value={targetValue(target)}
          style={{ maxWidth: '100%' }}
          onChange={(e) => {
            setStill({ status: 'idle' });
            setLutError(null);
            setTarget(parseTarget(e.target.value));
          }}
        >
          <option value="">{t('inspector.itemPickNone')}</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : null}
      <Inspector
        job={job}
        target={target}
        onCommand={onCommand}
        onAccurateFrame={folder ? onAccurateFrame : undefined}
        onPickLut={target?.kind === 'clip' ? onPickLut : undefined}
        still={still}
        lutError={lutError}
        stabilisationStatus={stabilisationStatus}
        retryStabilisation={() => setProbeAttempt((n) => n + 1)}
      />
    </div>
  );
}

interface Option {
  value: string;
  label: string;
}

/** The texts and elements of the job: the timeline selects clips, so these need their own way in. */
function buildOptions(job: Record<string, unknown> | null): Option[] {
  const out: Option[] = [];
  if (!job) return out;
  const activeCards = ({ 1: 'cards', 2: 't2.cards', 3: 't3.cards', 4: 'cards', 5: 't4.cards' } as Record<number, ItemKind>)[Number(job.template_id ?? 1)];
  for (const kind of ITEM_KINDS) {
    if (kind.endsWith('cards') && kind !== activeCards) continue;
    itemsFor(job, kind).forEach((item, i) => {
      if (item && typeof item === 'object' && !Array.isArray(item))
        out.push({ value: `item:${kind}:${i}`, label: `${kind} ${i + 1}` });
    });
  }
  return out;
}
