// Controller of the auto-captions wizard (P26): drives wizardReducer, calls the engine RPCs and edits the project.
import type { Draft } from 'immer';
import type {
  MantegleApi,
  ProjectData,
  RpcErrorInfo,
  RpcMethods,
  RpcOutcome,
  SidecarEvent,
} from '../../shared/ipc';
import { resolveVideoSource } from '../preview/previewSupport';
import { cacheDirFor } from '../store/mediaStore';
import { initialWizardState, wizardReducer } from './wizardMachine';
import type {
  WizardEvent,
  WizardLanguage,
  WizardModel,
  WizardState,
  WizardStyle,
} from './wizardMachine';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The part of the project store the wizard needs (projectStore satisfies it). */
export interface ProjectLike {
  getState(): {
    folder: string | null;
    history: { present: ProjectData } | null;
    edit(recipe: (draft: Draft<ProjectData>) => void): void;
  };
}

export interface AutoCaptionsDeps {
  rpc: () => MantegleApi['rpc'] | undefined;
  onEvent: () => MantegleApi['onEvent'] | undefined;
  project: ProjectLike;
  /** Reserved for time-based behaviour; unused so far. */
  now?: () => number;
}

export interface AutoCaptionsController {
  getState(): WizardState;
  subscribe(listener: (state: WizardState) => void): () => void;
  setOptions(o: { language?: WizardLanguage; model?: WizardModel; style?: WizardStyle }): void;
  /** Resolves when the run ended (review, error or cancelled). Only acts in the 'options' step. */
  start(): Promise<void>;
  cancel(): Promise<void>;
  /** Writes the stream into the job (one undoable edit). False when it did not apply. */
  apply(): boolean;
  retry(): void;
}

export interface ApplyCaptionsOptions {
  srt: string;
  wordsJson: string;
  style: WizardStyle;
}

/** A captions value that is neither missing nor an array is the legacy dict format. */
export function isLegacyCaptions(job: Obj): boolean {
  const cur = job['captions'];
  return cur !== undefined && cur !== null && !Array.isArray(cur);
}

/**
 * Sets/replaces job.captions[0] in place (call it on an immer draft). Keeps every other key of an existing
 * stream. Returns false, touching nothing, when the job uses the legacy dict captions.
 */
export function applyCaptionsToJob(job: Obj, o: ApplyCaptionsOptions): boolean {
  if (isLegacyCaptions(job)) return false;
  if (!Array.isArray(job['captions'])) job['captions'] = [];
  const caps = job['captions'] as unknown[];
  if (!isObj(caps[0])) caps[0] = {};
  const stream = caps[0] as Obj;
  stream['srt'] = o.srt;
  if (o.style === 'words') {
    stream['words_json'] = o.wordsJson;
    stream['karaoke'] = 'highlight';
  } else {
    delete stream['words_json'];
    delete stream['karaoke'];
  }
  return true;
}

type Rpc = NonNullable<ReturnType<AutoCaptionsDeps['rpc']>>;
type SlowMethod = 'download_model' | 'transcribe';
interface Inflight {
  run: number;
  handle: string | null;
  cancelled: boolean;
  off: () => void;
}

export function createAutoCaptionsController(deps: AutoCaptionsDeps): AutoCaptionsController {
  let state = initialWizardState();
  let run = 0;
  let inflight: Inflight | null = null;
  const listeners = new Set<(s: WizardState) => void>();

  const dispatch = (event: WizardEvent): void => {
    const next = wizardReducer(state, event);
    if (next === state) return;
    state = next;
    for (const l of [...listeners]) l(state);
  };
  const fail = (code: string, message: string): void => dispatch({ type: 'fail', code, message });
  const failWith = (e: RpcErrorInfo): void => {
    if (e.code === 'CANCELLED') dispatch({ type: 'cancel' });
    else fail(e.code, e.message);
  };
  const sendCancel = async (jobId: string): Promise<void> => {
    try {
      await deps.rpc()?.invoke('cancel', { jobId });
    } catch {
      // the running call reports its own end
    }
  };

  // One slow call at a time: the first progress/log event with a 'req-' jobId is this call's cancel handle.
  const tracked = async <M extends SlowMethod>(
    rpc: Rpc,
    method: M,
    params: RpcMethods[M]['params'],
    myRun: number,
  ): Promise<RpcOutcome<RpcMethods[M]['result']>> => {
    const f: Inflight = { run: myRun, handle: null, cancelled: false, off: () => undefined };
    inflight = f;
    const subscribe = deps.onEvent();
    if (subscribe) {
      f.off = subscribe(
        (e: SidecarEvent) => {
          const id = e.jobId;
          if (typeof id !== 'string' || !id.startsWith('req-')) return;
          if (f.handle === null) {
            f.handle = id;
            if (f.cancelled) void sendCancel(id);
          }
          if (id !== f.handle || e.event !== 'progress' || f.run !== run) return;
          const pct = e['pct'];
          if (typeof pct === 'number') dispatch({ type: 'progress', fraction: pct / 100 });
        },
        { events: ['progress', 'log'] },
      );
    }
    try {
      return await rpc.invoke(method, params);
    } finally {
      f.off();
      if (inflight === f) inflight = null;
    }
  };

  const start = async (): Promise<void> => {
    if (state.step !== 'options') return;
    const ps = deps.project.getState();
    const rpc = deps.rpc();
    const project = ps.history?.present;
    if (!project || ps.folder === null) {
      fail('NO_PROJECT', 'Open a project first');
      return;
    }
    const media = resolveVideoSource(project.job['video'], ps.folder, project.media);
    if (media === null) {
      fail('NO_VIDEO', 'Import a video first');
      return;
    }
    if (!rpc) {
      fail('RPC_UNAVAILABLE', 'The engine is not available');
      return;
    }
    const cache = cacheDirFor(ps.folder);
    const { language, model } = state;
    dispatch({ type: 'start' });
    const my = ++run;
    const stale = (): boolean => my !== run;
    try {
      const lm = await rpc.invoke('list_models', { cache_dir: cache });
      if (stale()) return;
      if (!lm.ok) {
        failWith(lm.error);
        return;
      }
      if (lm.result.ai_installed === false) {
        fail('AI_NOT_INSTALLED', 'faster-whisper is not installed');
        return;
      }
      const installed = lm.result.models.some((m) => m.name === model && m.installed);
      dispatch({ type: 'modelChecked', installed });
      if (!installed) {
        const dl = await tracked(rpc, 'download_model', { model, cache_dir: cache }, my);
        if (stale()) return;
        if (!dl.ok) {
          failWith(dl.error);
          return;
        }
        dispatch({ type: 'downloaded' });
      }
      const tr = await tracked(rpc, 'transcribe', { media, language, model, cache_dir: cache }, my);
      if (stale()) return;
      if (!tr.ok) {
        failWith(tr.error);
        return;
      }
      dispatch({
        type: 'transcribed',
        result: {
          wordsPath: tr.result.words_path,
          srtPath: tr.result.srt_path,
          language: tr.result.language,
          duration: tr.result.duration,
          model: tr.result.model,
          nWords: tr.result.n_words,
        },
      });
    } catch (e) {
      if (!stale()) fail('RPC_FAILED', e instanceof Error ? e.message : String(e));
    }
  };

  const cancel = async (): Promise<void> => {
    const { step } = state;
    if (step !== 'checking' && step !== 'download' && step !== 'transcribing') return;
    const f = inflight;
    run++;
    dispatch({ type: 'cancel' });
    if (!f) return;
    f.cancelled = true;
    if (f.handle !== null) await sendCancel(f.handle);
  };

  const apply = (): boolean => {
    const { step, result, style } = state;
    if (step !== 'review' || result === null) return false;
    const ps = deps.project.getState();
    const present = ps.history?.present;
    if (!present) {
      fail('NO_PROJECT', 'Open a project first');
      return false;
    }
    if (isLegacyCaptions(present.job)) {
      fail('LEGACY_CAPTIONS', 'This project uses an older captions format that cannot be changed');
      return false;
    }
    ps.edit((draft) => {
      applyCaptionsToJob(draft.job, { srt: result.srtPath, wordsJson: result.wordsPath, style });
    });
    dispatch({ type: 'applied' });
    return true;
  };

  return {
    getState: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    setOptions: (o) => dispatch({ type: 'setOptions', ...o }),
    start,
    cancel,
    apply,
    retry: () => dispatch({ type: 'retry' }),
  };
}
