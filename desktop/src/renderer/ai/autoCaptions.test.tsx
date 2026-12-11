// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { produce } from 'immer';
import '../src/i18n';
import { matchesEventFilter } from '../../shared/ipc';
import type { EventFilter, ProjectData, RpcOutcome, SidecarEvent } from '../../shared/ipc';
import { AutoCaptionsWizard } from './AutoCaptionsWizard';
import { applyCaptionsToJob, createAutoCaptionsController } from './autoCaptions';
import type { AutoCaptionsDeps } from './autoCaptions';

afterEach(cleanup);

type Handler = (params: unknown) => Promise<RpcOutcome<unknown>>;
const ok = (result: unknown): RpcOutcome<unknown> => ({ ok: true, result });
const err = (code: string, message = code): RpcOutcome<unknown> => ({
  ok: false,
  error: { code, message },
});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const OUT = '/proj.mtproj/cache/transcripts/k';
const TRANSCRIPT = {
  words_path: `${OUT}/words.json`,
  srt_path: `${OUT}/transcript.srt`,
  language: 'ar',
  duration: 4.2,
  model: 'base',
  n_words: 9,
};
const models = (installed: boolean, aiInstalled = true) => ({
  models: [{ name: 'base', size_mb: 145, installed, path: installed ? '/m/base' : null }],
  models_dir: '/m',
  ai_installed: aiInstalled,
});

function setup(job: Record<string, unknown> = { video: '/m/clip.mp4' }) {
  const calls: { method: string; params: unknown }[] = [];
  const handlers: Record<string, Handler> = {
    list_models: async () => ok(models(true)),
    download_model: async () =>
      ok({
        model: 'base',
        path: '/m/base',
        size_mb: 145,
        installed: true,
        already_installed: false,
      }),
    transcribe: async () => ok(TRANSCRIPT),
    cancel: async () => ok({ jobId: '', state: 'cancelled', cancelled: true }),
  };
  const subs = new Set<{ listener: (e: SidecarEvent) => void; filter: EventFilter | undefined }>();
  const emit = (e: SidecarEvent): void => {
    for (const s of [...subs]) if (matchesEventFilter(e, s.filter)) s.listener(e);
  };
  let data: ProjectData = { version: 1, job, ui: {}, media: [] };
  const rpc = {
    invoke: async (method: string, params?: unknown) => {
      calls.push({ method, params });
      const h = handlers[method];
      return h ? h(params) : ok({});
    },
  } as unknown as NonNullable<ReturnType<AutoCaptionsDeps['rpc']>>;
  const deps: AutoCaptionsDeps = {
    rpc: () => rpc,
    onEvent: () => (listener, filter) => {
      const sub = { listener, filter };
      subs.add(sub);
      return () => {
        subs.delete(sub);
      };
    },
    project: {
      getState: () => ({
        folder: '/proj.mtproj',
        history: { present: data },
        edit: (recipe) => {
          data = produce(data, recipe as never) as ProjectData;
        },
      }),
    },
  };
  return { calls, handlers, emit, deps, project: () => data };
}

const progress = (jobId: string, pct: number): SidecarEvent => ({ event: 'progress', jobId, pct });
const methods = (calls: { method: string }[]): string[] => calls.map((c) => c.method);

describe('auto captions controller', () => {
  it('installed model -> transcribe -> review -> apply as SRT', async () => {
    const env = setup();
    const c = createAutoCaptionsController(env.deps);
    c.setOptions({ language: 'ar' });
    await c.start();
    expect(c.getState()).toMatchObject({ step: 'review', result: { nWords: 9, language: 'ar' } });
    expect(env.calls).toEqual([
      { method: 'list_models', params: { cache_dir: '/proj.mtproj/cache' } },
      {
        method: 'transcribe',
        params: {
          media: '/m/clip.mp4',
          language: 'ar',
          model: 'base',
          cache_dir: '/proj.mtproj/cache',
        },
      },
    ]);
    expect(c.apply()).toBe(true);
    expect(c.getState().step).toBe('done');
    expect(env.project().job['captions']).toEqual([{ srt: TRANSCRIPT.srt_path }]);
  });

  it('applies as words (karaoke) and keeps the other stream keys', async () => {
    const env = setup({
      video: '/m/clip.mp4',
      captions: [{ srt: '/old.srt', font: 'Cairo' }, { srt: '/b.srt' }],
    });
    const c = createAutoCaptionsController(env.deps);
    c.setOptions({ style: 'words' });
    await c.start();
    expect(c.apply()).toBe(true);
    expect(env.project().job['captions']).toEqual([
      {
        srt: TRANSCRIPT.srt_path,
        font: 'Cairo',
        words_json: TRANSCRIPT.words_path,
        karaoke: 'highlight',
      },
      { srt: '/b.srt' },
    ]);
  });

  it('missing model -> download with progress -> transcribe', async () => {
    const env = setup();
    env.handlers['list_models'] = async () => ok(models(false));
    const gate = deferred();
    env.handlers['download_model'] = async () => {
      env.emit(progress('j1', 90));
      env.emit(progress('req-7', 40));
      await gate.promise;
      env.emit(progress('req-8', 80));
      return ok({});
    };
    const c = createAutoCaptionsController(env.deps);
    const p = c.start();
    await waitFor(() => expect(c.getState().progress).toBeCloseTo(0.4));
    expect(c.getState().step).toBe('download');
    gate.resolve();
    await p;
    expect(c.getState().step).toBe('review');
    expect(methods(env.calls)).toEqual(['list_models', 'download_model', 'transcribe']);
    expect(env.calls[1]?.params).toEqual({ model: 'base', cache_dir: '/proj.mtproj/cache' });
  });

  it('AI_NOT_INSTALLED from transcribe and from list_models shows guidance state', async () => {
    const env = setup();
    env.handlers['transcribe'] = async () => err('AI_NOT_INSTALLED', 'faster-whisper missing');
    const c = createAutoCaptionsController(env.deps);
    await c.start();
    expect(c.getState()).toMatchObject({ step: 'error', error: { guidance: true } });

    const env2 = setup();
    env2.handlers['list_models'] = async () => ok(models(false, false));
    const c2 = createAutoCaptionsController(env2.deps);
    await c2.start();
    expect(c2.getState().error?.code).toBe('AI_NOT_INSTALLED');
    expect(methods(env2.calls)).toEqual(['list_models']);
  });

  it('MODEL_NOT_INSTALLED ends in error; retry keeps the choices', async () => {
    const env = setup();
    env.handlers['transcribe'] = async () => err('MODEL_NOT_INSTALLED');
    const c = createAutoCaptionsController(env.deps);
    c.setOptions({ language: 'en' });
    await c.start();
    expect(c.getState()).toMatchObject({
      step: 'error',
      error: { code: 'MODEL_NOT_INSTALLED', guidance: false },
    });
    c.retry();
    expect(c.getState()).toMatchObject({ step: 'options', language: 'en', error: null });
  });

  it('cancel during transcribe sends cancel with the adopted req id', async () => {
    const env = setup();
    const gate = deferred();
    env.handlers['transcribe'] = async () => {
      env.emit({ event: 'log', jobId: 'req-9', message: 'extracting audio' });
      await gate.promise;
      return err('CANCELLED');
    };
    const c = createAutoCaptionsController(env.deps);
    const p = c.start();
    await waitFor(() => expect(c.getState().step).toBe('transcribing'));
    await c.cancel();
    expect(env.calls).toContainEqual({ method: 'cancel', params: { jobId: 'req-9' } });
    expect(c.getState().step).toBe('cancelled');
    gate.resolve();
    await p;
    expect(c.getState().step).toBe('cancelled');
  });

  it('stays cancelled when the cancelled call rejects', async () => {
    const env = setup();
    const gate = deferred();
    env.handlers['transcribe'] = async () => {
      env.emit(progress('req-3', 10));
      await gate.promise;
      throw new Error('boom');
    };
    const c = createAutoCaptionsController(env.deps);
    const p = c.start();
    await waitFor(() => expect(c.getState().step).toBe('transcribing'));
    await c.cancel();
    gate.resolve();
    await p;
    expect(c.getState()).toMatchObject({ step: 'cancelled', error: null });
  });

  it('no video -> error without any RPC call', async () => {
    const env = setup({});
    const c = createAutoCaptionsController(env.deps);
    await c.start();
    expect(c.getState()).toMatchObject({ step: 'error', error: { code: 'NO_VIDEO' } });
    expect(env.calls).toEqual([]);
  });

  it('refuses legacy dict captions on apply', async () => {
    const env = setup({ video: '/m/clip.mp4', captions: { srt: '/x.srt' } });
    const c = createAutoCaptionsController(env.deps);
    await c.start();
    expect(c.apply()).toBe(false);
    expect(c.getState().error?.code).toBe('LEGACY_CAPTIONS');
    expect(env.project().job['captions']).toEqual({ srt: '/x.srt' });
  });
});

describe('applyCaptionsToJob', () => {
  const OPTS = { srt: '/c/t.srt', wordsJson: '/c/w.json', style: 'srt' as const };

  it('SRT drops the words keys and keeps the other keys and streams', () => {
    const before = {
      captions: [
        { srt: '/old.srt', words_json: '/old.json', karaoke: 'highlight', font: 'Cairo' },
        { srt: '/b.srt' },
      ],
    };
    const after = produce(before, (j) => {
      expect(applyCaptionsToJob(j, OPTS)).toBe(true);
    });
    expect(after.captions[0]).toEqual({ srt: '/c/t.srt', font: 'Cairo' });
    expect(after.captions[1]).toEqual({ srt: '/b.srt' });
  });

  it('words sets words_json and karaoke', () => {
    const after = produce({ captions: [{ srt: '/a.srt' }] }, (j) => {
      applyCaptionsToJob(j, { ...OPTS, style: 'words' });
    });
    expect(after.captions[0]).toEqual({
      srt: '/c/t.srt',
      words_json: '/c/w.json',
      karaoke: 'highlight',
    });
  });

  it('creates the array and the stream when missing', () => {
    const after = produce({} as Record<string, unknown>, (j) => {
      applyCaptionsToJob(j, OPTS);
    });
    expect(after['captions']).toEqual([{ srt: '/c/t.srt' }]);
  });

  it('refuses the legacy dict format without touching it', () => {
    const before = { captions: { srt: '/x.srt' } };
    let result = true;
    const after = produce(before, (j) => {
      result = applyCaptionsToJob(j, OPTS);
    });
    expect(result).toBe(false);
    expect(after).toBe(before);
  });
});

describe('AutoCaptionsWizard', () => {
  const step = (): string | null => screen.getByTestId('wizard-step').getAttribute('data-step');

  it('runs the whole flow and applies as words', async () => {
    const env = setup();
    let applied = 0;
    render(
      <AutoCaptionsWizard
        controller={createAutoCaptionsController(env.deps)}
        onApplied={() => {
          applied++;
        }}
      />,
    );
    expect(step()).toBe('options');
    expect((screen.getByTestId('wizard-model') as HTMLSelectElement).value).toBe('base');
    fireEvent.change(screen.getByTestId('wizard-language'), { target: { value: 'ar' } });
    fireEvent.change(screen.getByTestId('wizard-style'), { target: { value: 'words' } });
    fireEvent.click(screen.getByTestId('wizard-start'));
    await waitFor(() => expect(step()).toBe('review'));
    expect(screen.getByTestId('wizard-srt').textContent).toBe(TRANSCRIPT.srt_path);
    fireEvent.click(screen.getByTestId('wizard-apply'));
    expect(step()).toBe('done');
    expect(applied).toBe(1);
    expect(env.project().job['captions']).toEqual([
      { srt: TRANSCRIPT.srt_path, words_json: TRANSCRIPT.words_path, karaoke: 'highlight' },
    ]);
  });

  it('shows the install guidance for AI_NOT_INSTALLED and retry goes back', async () => {
    const env = setup();
    env.handlers['transcribe'] = async () => err('AI_NOT_INSTALLED', 'faster-whisper missing');
    render(<AutoCaptionsWizard controller={createAutoCaptionsController(env.deps)} />);
    fireEvent.click(screen.getByTestId('wizard-start'));
    const guidance = await screen.findByTestId('wizard-guidance');
    expect(guidance.textContent).toContain('pip install faster-whisper');
    expect(screen.getByTestId('wizard-error')).toBeTruthy();
    fireEvent.click(screen.getByTestId('wizard-retry'));
    expect(step()).toBe('options');
  });

  it('shows progress and cancels', async () => {
    const env = setup();
    const gate = deferred();
    env.handlers['transcribe'] = async () => {
      env.emit(progress('req-5', 50));
      await gate.promise;
      return err('CANCELLED');
    };
    render(<AutoCaptionsWizard controller={createAutoCaptionsController(env.deps)} />);
    fireEvent.click(screen.getByTestId('wizard-start'));
    await waitFor(() =>
      expect((screen.getByTestId('wizard-progress') as HTMLProgressElement).value).toBe(50),
    );
    fireEvent.click(screen.getByTestId('wizard-cancel'));
    await waitFor(() => expect(step()).toBe('cancelled'));
    expect(env.calls).toContainEqual({ method: 'cancel', params: { jobId: 'req-5' } });
    gate.resolve();
  });

  it('asks for a video when the project has none', async () => {
    const env = setup({});
    render(<AutoCaptionsWizard controller={createAutoCaptionsController(env.deps)} />);
    fireEvent.click(screen.getByTestId('wizard-start'));
    const error = await screen.findByTestId('wizard-error');
    expect(error.textContent).toBe('Import a video first');
  });
});
