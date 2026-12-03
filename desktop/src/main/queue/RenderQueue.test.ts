import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { QueueEnqueueRequest, SidecarEvent } from '../../shared/ipc';
import { QueueError, RenderQueue, canTransition } from './RenderQueue';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const ev = (jobId: string, event: string, extra: Record<string, unknown> = {}): SidecarEvent => ({
  event,
  jobId,
  ...extra,
});
const req = (over: Partial<QueueEnqueueRequest> = {}): QueueEnqueueRequest => ({
  project: 'P1',
  projectName: 'Proj',
  job: { schema_version: 1 },
  preset: 'youtube_1080p',
  encoder: 'cpu',
  bestQuality: false,
  outputDir: '/out',
  fileName: '{project}_{preset}',
  ...over,
});

interface Opts {
  saved?: Map<string, unknown>;
  before?: SidecarEvent[];
  dirOk?: boolean;
}
function harness(o: Opts = {}) {
  let handler: (e: SidecarEvent) => void = () => undefined;
  let off = 0;
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let n = 0;
  const rpc = {
    request: async (method: string, params?: object): Promise<unknown> => {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === 'render') {
        const jobId = `j${++n}`;
        for (const e of o.before ?? []) handler({ ...e, jobId }); // events before the response resolves
        return { jobId, state: 'queued', position: 0 };
      }
      return { jobId: p['jobId'], state: 'cancelling', cancelled: true };
    },
  };
  const saved = o.saved ?? new Map<string, unknown>();
  const q = new RenderQueue({
    rpc,
    onSidecarEvent: (fn) => {
      handler = fn;
      return () => {
        off += 1;
        handler = () => undefined;
      };
    },
    store: {
      load: async (k) => saved.get(k) ?? null,
      save: async (k, d) => {
        saved.set(k, JSON.parse(JSON.stringify(d)));
      },
    },
    dirExists: () => o.dirOk !== false,
  });
  return {
    q,
    calls,
    saved,
    offCount: () => off,
    emit: (e: SidecarEvent) => handler(e),
    renders: () => calls.filter((c) => c.method === 'render'),
  };
}

describe('RenderQueue', () => {
  it('runs one job at a time; the second starts only after the first finishes', async () => {
    const h = harness();
    const a = h.q.enqueue(req({ fileName: 'a' }));
    const b = h.q.enqueue(req({ fileName: 'b' }));
    await tick();
    expect(h.renders()).toHaveLength(1);
    expect([h.q.get(a.id)?.state, h.q.get(b.id)?.state]).toEqual(['running', 'pending']);
    h.emit(ev('j1', 'state', { state: 'done' }));
    await tick();
    expect(h.renders()).toHaveLength(2);
    expect([h.q.get(a.id)?.state, h.q.get(b.id)?.state]).toEqual(['done', 'running']);
  });

  it('accepts valid transitions and rejects invalid ones', async () => {
    expect(canTransition('pending', 'running')).toBe(true);
    expect(canTransition('failed', 'pending')).toBe(true);
    expect(canTransition('done', 'running')).toBe(false);
    expect(canTransition('cancelled', 'running')).toBe(false);
    const h = harness();
    const a = h.q.enqueue(req());
    await tick();
    h.emit(ev('j1', 'state', { state: 'done' }));
    expect(() => h.q.retry(a.id)).toThrow(QueueError);
  });

  it('routes progress to the right job and ignores late events of an earlier job', async () => {
    const h = harness();
    const a = h.q.enqueue(req({ fileName: 'a' }));
    const b = h.q.enqueue(req({ fileName: 'b' }));
    await tick();
    h.emit(ev('j1', 'progress', { pct: 40, eta: 3 }));
    expect(h.q.get(a.id)?.progress).toBe(40);
    h.emit(ev('j1', 'state', { state: 'done' }));
    await tick();
    h.emit(ev('j1', 'progress', { pct: 90 })); // late
    expect(h.q.get(b.id)?.progress).toBe(0);
    expect(h.q.get(a.id)).toMatchObject({ state: 'done', progress: 100 });
    h.emit(ev('j2', 'progress', { pct: 10 }));
    expect(h.q.get(b.id)?.progress).toBe(10);
  });

  it('replays events that arrive before the render response', async () => {
    const h = harness({
      before: [ev('', 'progress', { pct: 55 }), ev('', 'state', { state: 'done' })],
    });
    const a = h.q.enqueue(req());
    await tick();
    expect(h.q.get(a.id)).toMatchObject({ state: 'done', progress: 100 });
  });

  it('keeps a CPU-fallback warning on a finished render (not a failure)', async () => {
    const h = harness();
    const a = h.q.enqueue(req({ encoder: 'h264_nvenc' }));
    await tick();
    h.emit(ev('j1', 'warning', { message: 'h264_nvenc is not usable: falling back to libx264' }));
    h.emit(ev('j1', 'state', { state: 'done' }));
    const job = h.q.get(a.id);
    expect(job?.state).toBe('done');
    expect(job?.error).toBeNull();
    expect(job?.warnings).toHaveLength(1);
  });

  it('cancels the active job and a late failure event cannot change the result', async () => {
    const h = harness();
    const a = h.q.enqueue(req());
    await tick();
    expect(h.q.cancel(a.id)).toBe(true);
    expect(h.q.get(a.id)?.state).toBe('cancelling');
    expect(h.calls.some((c) => c.method === 'cancel' && c.params['jobId'] === 'j1')).toBe(true);
    h.emit(ev('j1', 'error', { code: 'CANCELLED', message: 'the render was cancelled' }));
    h.emit(ev('j1', 'state', { state: 'error' }));
    expect(h.q.get(a.id)).toMatchObject({ state: 'cancelled', error: null });
    h.emit(ev('j1', 'error', { code: 'RENDER_FAILED', message: 'late' }));
    h.emit(ev('j1', 'state', { state: 'error' }));
    expect(h.q.get(a.id)?.state).toBe('cancelled');
  });

  it('cancels a pending job without calling the engine', async () => {
    const h = harness();
    h.q.enqueue(req({ fileName: 'a' }));
    const b = h.q.enqueue(req({ fileName: 'b' }));
    await tick();
    expect(h.q.cancel(b.id)).toBe(true);
    expect(h.q.get(b.id)?.state).toBe('cancelled');
    expect(h.calls.filter((c) => c.method === 'cancel')).toHaveLength(0);
  });

  it('retries a failed job: transient state is reset and it executes again', async () => {
    const h = harness();
    const a = h.q.enqueue(req());
    await tick();
    h.emit(ev('j1', 'progress', { pct: 30 }));
    h.emit(ev('j1', 'error', { code: 'RENDER_FAILED', message: 'ffmpeg exited' }));
    h.emit(ev('j1', 'state', { state: 'error' }));
    expect(h.q.get(a.id)).toMatchObject({ state: 'failed', error: { code: 'RENDER_FAILED' } });
    const again = h.q.retry(a.id);
    expect(again).toMatchObject({ state: 'running', progress: 0, error: null });
    await tick();
    expect(h.renders()).toHaveLength(2);
  });

  it('survives serialization; an interrupted active job is failed, not re-run', async () => {
    const saved = new Map<string, unknown>();
    const h1 = harness({ saved });
    h1.q.enqueue(req({ fileName: 'a' }));
    h1.q.enqueue(req({ fileName: 'b' }));
    await tick();
    await h1.q.flush();
    const h2 = harness({ saved });
    const snap = await h2.q.restore('P1');
    expect(snap.jobs.map((j) => j.state)).toEqual(['failed', 'pending']);
    expect(snap.jobs[0]?.error?.code).toBe('INTERRUPTED');
    expect(snap.paused).toBe(true);
    await tick();
    expect(h2.renders()).toHaveLength(0);
    expect((await h2.q.restore('P1')).jobs).toHaveLength(2); // restoring twice adds nothing
    h2.q.resume();
    await tick();
    expect(h2.renders()).toHaveLength(1);
  });

  it('drops invalid persisted data without touching other projects', async () => {
    const saved = new Map<string, unknown>();
    const h1 = harness({ saved });
    h1.q.enqueue(req());
    await tick();
    await h1.q.flush();
    saved.set('P2', { version: 1, project: 'P2', jobs: [{ id: 'x' }, 42] });
    saved.set('P3', 'garbage');
    const h2 = harness({ saved });
    expect((await h2.q.restore('P2')).jobs).toEqual([]);
    expect((await h2.q.restore('P3')).jobs).toEqual([]);
    expect((await h2.q.restore('P1')).jobs).toHaveLength(1);
  });

  it('sends preset, encoder and the quick-test range without replacing the final output', async () => {
    const h = harness();
    h.q.enqueue(
      req({
        preset: 'shorts',
        encoder: 'h264_nvenc',
        bestQuality: true,
        quickTest: { start: 2, end: 8 },
      }),
    );
    await tick();
    const params = h.renders()[0]?.params as {
      job: Record<string, unknown>;
      preset: string;
      encoder: string;
      best_quality?: boolean;
    };
    expect(params.preset).toBe('shorts');
    expect(params.encoder).toBe('h264_nvenc');
    expect(params.best_quality).toBe(true);
    expect(params.job['export_range']).toEqual({ start: 2, end: 8 });
    expect(params.job['output']).toBe(join('/out', 'Proj_shorts_quicktest.mp4'));
    expect(params.job['output']).not.toBe(join('/out', 'Proj_shorts.mp4'));
  });

  it('rejects invalid templates and missing folders before anything is queued', () => {
    const h = harness();
    expect(() => h.q.enqueue(req({ fileName: 'a/b' }))).toThrow(QueueError);
    expect(() => h.q.enqueue(req({ fileName: '{nope}' }))).toThrow(QueueError);
    expect(() => h.q.enqueue(req({ quickTest: { start: 5, end: 1 } }))).toThrow(QueueError);
    const missing = harness({ dirOk: false });
    expect(() => missing.q.enqueue(req())).toThrow(QueueError);
    expect(h.q.list('P1').jobs).toHaveLength(0);
    expect(missing.q.list('P1').jobs).toHaveLength(0);
  });

  it('exposes a copyable diagnostic log for a failed render', async () => {
    const h = harness();
    const a = h.q.enqueue(req());
    await tick();
    h.emit(ev('j1', 'log', { message: 'frame 10 encoded' }));
    h.emit(
      ev('j1', 'error', {
        code: 'RENDER_FAILED',
        message: 'boom',
        details: { traceback: 'Traceback: x' },
      }),
    );
    h.emit(ev('j1', 'state', { state: 'error' }));
    const text = h.q.log(a.id);
    expect(text).toContain('RENDER_FAILED: boom');
    expect(text).toContain('frame 10 encoded');
    expect(text).toContain('Traceback: x');
  });

  it('removes its listener on shutdown and stops accepting work', async () => {
    const h = harness();
    const a = h.q.enqueue(req());
    await tick();
    await h.q.shutdown();
    expect(h.offCount()).toBe(1);
    h.emit(ev('j1', 'state', { state: 'done' }));
    expect(h.q.get(a.id)?.state).toBe('running'); // never silently marked as done
    expect(() => h.q.enqueue(req({ fileName: 'z' }))).toThrow(QueueError);
  });
});
