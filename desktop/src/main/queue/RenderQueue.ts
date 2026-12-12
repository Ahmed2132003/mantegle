import { resolveProjectBroll } from '../../shared/projectBroll';
import { resolveProjectLuts } from '../../shared/projectLuts';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expandFileTemplate, validateFileTemplate } from '../../shared/ipc';
import type {
  QueueEnqueueRequest,
  QueueJob,
  QueueSnapshot,
  RenderJobState,
  SidecarEvent,
} from '../../shared/ipc';

// No electron imports on purpose: the queue is unit-tested under plain node.

export class QueueError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'QueueError';
  }
}

export const QUEUE_FORMAT_VERSION = 1;
const MAX_LOG_LINES = 300;
const MAX_LOG_CHARS = 2000;
const MAX_FINISHED = 50;
const STATES: readonly RenderJobState[] = [
  'pending',
  'running',
  'cancelling',
  'done',
  'failed',
  'cancelled',
];
const NEXT: Record<RenderJobState, readonly RenderJobState[]> = {
  pending: ['running', 'cancelled'],
  running: ['cancelling', 'done', 'failed', 'cancelled'],
  cancelling: ['cancelled', 'done', 'failed'],
  done: [],
  failed: ['pending'],
  cancelled: ['pending'],
};

export function canTransition(from: RenderJobState, to: RenderJobState): boolean {
  return NEXT[from].includes(to);
}
const isFinal = (s: RenderJobState): boolean => s === 'done' || s === 'failed' || s === 'cancelled';

export interface QueueStore {
  load(project: string): Promise<unknown>;
  save(project: string, data: unknown): Promise<void>;
}
export interface QueueDeps {
  rpc: { request(method: string, params?: object): Promise<unknown> };
  onSidecarEvent(fn: (e: SidecarEvent) => void): () => void;
  store: QueueStore;
  dirExists(dir: string): boolean;
  now?: () => number;
  newId?: () => string;
}

type Obj = Record<string, unknown>;
interface Rec extends QueueJob {
  payload: QueueEnqueueRequest;
  logLines: string[];
  engineJobId: string | null;
  cancelRequested: boolean;
}

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** Validates the shape of an enqueue request (also used for persisted payloads). */
export function parseRequest(raw: unknown): QueueEnqueueRequest {
  const bad = (why: string): never => {
    throw new QueueError('INVALID_REQUEST', why);
  };
  if (!isObj(raw)) return bad('request must be an object');
  const { project, projectName, job, preset, encoder, outputDir, fileName, quickTest } = raw;
  if (
    !isStr(project) ||
    !isStr(projectName) ||
    !isStr(preset) ||
    !isStr(encoder) ||
    !isStr(outputDir) ||
    typeof fileName !== 'string'
  ) {
    return bad('missing or invalid field');
  }
  if (!isObj(job)) return bad('job must be an object');
  let range: { start: number; end: number } | undefined;
  if (quickTest !== undefined) {
    const s = isObj(quickTest) ? num(quickTest['start']) : null;
    const e = isObj(quickTest) ? num(quickTest['end']) : null;
    if (s === null || e === null || s < 0 || e <= s) return bad('invalid quick-test range');
    range = { start: s, end: e };
  }
  return {
    project,
    projectName,
    job,
    preset,
    encoder,
    bestQuality: raw['bestQuality'] === true,
    outputDir,
    fileName,
    ...(range ? { quickTest: range } : {}),
  };
}

function renderParams(r: Rec): Obj {
  const p = r.payload;
  const job: Obj = { ...resolveProjectBroll(resolveProjectLuts(p.job, r.project), r.project), output: r.outputPath };
  // The quick-test range travels inside the job; the output name already carries _quicktest.
  if (p.quickTest) job['export_range'] = { ...p.quickTest };
  return {
    job,
    preset: p.preset,
    encoder: p.encoder,
    ...(p.bestQuality ? { best_quality: true } : {}),
  };
}

const toView = (r: Rec): QueueJob => ({
  id: r.id,
  project: r.project,
  title: r.title,
  state: r.state,
  progress: r.progress,
  eta: r.eta,
  outputPath: r.outputPath,
  preset: r.preset,
  encoder: r.encoder,
  bestQuality: r.bestQuality,
  quickTest: r.quickTest,
  error: r.error,
  warnings: [...r.warnings],
  createdAt: r.createdAt,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
});
const toPersisted = (r: Rec): Obj => ({
  ...toView(r),
  payload: r.payload,
  logLines: r.logLines.slice(),
});

function parseRec(raw: unknown, project: string): Rec | null {
  if (!isObj(raw)) return null;
  const { id, state, outputPath, title, error } = raw;
  const createdAt = num(raw['createdAt']);
  if (!isStr(id) || !isStr(outputPath) || !isStr(title) || createdAt === null) return null;
  if (!STATES.includes(state as RenderJobState)) return null;
  let payload: QueueEnqueueRequest;
  try {
    payload = parseRequest(raw['payload']);
  } catch {
    return null;
  }
  if (payload.project !== project) return null;
  return {
    id,
    project,
    title,
    state: state as RenderJobState,
    progress: Math.min(100, Math.max(0, num(raw['progress']) ?? 0)),
    eta: null,
    outputPath,
    preset: payload.preset,
    encoder: payload.encoder,
    bestQuality: payload.bestQuality,
    quickTest: payload.quickTest !== undefined,
    error:
      isObj(error) && isStr(error['code']) && typeof error['message'] === 'string'
        ? { code: error['code'], message: error['message'] }
        : null,
    warnings: strings(raw['warnings']),
    createdAt,
    startedAt: num(raw['startedAt']),
    finishedAt: num(raw['finishedAt']),
    payload,
    logLines: strings(raw['logLines']).slice(-MAX_LOG_LINES),
    engineJobId: null,
    cancelRequested: false,
  };
}

/** Invalid files and invalid entries are dropped; one project's file can never add jobs to another. */
export function parsePersisted(raw: unknown, project: string): Rec[] {
  if (!isObj(raw) || raw['version'] !== QUEUE_FORMAT_VERSION || raw['project'] !== project) return [];
  if (!Array.isArray(raw['jobs'])) return [];
  const seen = new Set<string>();
  const out: Rec[] = [];
  for (const j of raw['jobs']) {
    const rec = parseRec(j, project);
    if (rec && !seen.has(rec.id)) {
      seen.add(rec.id);
      out.push(rec);
    }
  }
  return out;
}

function errInfo(err: unknown): { code: string; message: string; details?: unknown } {
  const e = err as { code?: unknown; message?: unknown; info?: { details?: unknown } } | null;
  return {
    code: typeof e?.code === 'string' ? e.code : 'INTERNAL',
    message: typeof e?.message === 'string' ? e.message : String(err),
    details: e?.info?.details,
  };
}

/** Strictly serial render queue. Jobs of all projects share one lane; persistence is one file per project. */
export class RenderQueue {
  private readonly recs: Rec[] = [];
  private readonly listeners = new Set<(job: QueueJob, prev: RenderJobState | null) => void>();
  private readonly restoring = new Map<string, Promise<void>>();
  private readonly early: SidecarEvent[] = [];
  private active: Rec | null = null;
  private starting = false;
  private paused = false;
  private closed = false;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly off: () => void;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly deps: QueueDeps) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.off = deps.onSidecarEvent((e) => this.onEvent(e));
  }

  onChange(fn: (job: QueueJob, prev: RenderJobState | null) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  list(project: string): QueueSnapshot {
    return {
      jobs: this.recs.filter((r) => r.project === project).map(toView),
      paused: this.paused,
    };
  }

  get(id: string): QueueJob | undefined {
    const r = this.recs.find((x) => x.id === id);
    return r ? toView(r) : undefined;
  }

  /** Copyable diagnostic text of one job. */
  log(id: string): string {
    const r = this.find(id);
    const head = [`${r.title} (${r.id})`, `state: ${r.state}`, `preset: ${r.preset}, encoder: ${r.encoder}`];
    if (r.error) head.push(`error: ${r.error.code}: ${r.error.message}`);
    if (r.warnings.length > 0) head.push(`warnings: ${r.warnings.join(' | ')}`);
    return [...head, '', ...r.logLines].join('\n');
  }

  enqueue(raw: unknown): QueueJob {
    if (this.closed) throw new QueueError('CLOSED', 'the render queue is shut down');
    const p = parseRequest(raw);
    if (validateFileTemplate(p.fileName) !== null) {
      throw new QueueError('INVALID_TEMPLATE', `invalid file name template: ${p.fileName}`);
    }
    if (!this.deps.dirExists(p.outputDir)) {
      throw new QueueError('OUTPUT_DIR_MISSING', `output folder not found: ${p.outputDir}`);
    }
    const name = expandFileTemplate(
      p.fileName,
      {
        project: p.projectName,
        preset: p.preset,
        date: new Date(this.now()).toISOString().slice(0, 10),
      },
      p.quickTest !== undefined,
    );
    const outputPath = join(p.outputDir, name);
    const busy = this.recs.some(
      (r) => !isFinal(r.state) && r.outputPath.toLowerCase() === outputPath.toLowerCase(),
    );
    if (busy) throw new QueueError('OUTPUT_IN_USE', `another queued job writes ${outputPath}`);
    const rec: Rec = {
      id: this.newId(),
      project: p.project,
      title: name,
      state: 'pending',
      progress: 0,
      eta: null,
      outputPath,
      preset: p.preset,
      encoder: p.encoder,
      bestQuality: p.bestQuality,
      quickTest: p.quickTest !== undefined,
      error: null,
      warnings: [],
      createdAt: this.now(),
      startedAt: null,
      finishedAt: null,
      payload: p,
      logLines: [],
      engineJobId: null,
      cancelRequested: false,
    };
    this.recs.push(rec);
    this.paused = false;
    this.persist(rec.project);
    this.emit(rec, null);
    this.pump();
    return toView(rec);
  }

  cancel(id: string): boolean {
    const rec = this.find(id);
    if (rec.state === 'pending') {
      this.move(rec, 'cancelled', { finishedAt: this.now() });
      return true;
    }
    if (rec.state !== 'running') return false;
    rec.cancelRequested = true;
    this.move(rec, 'cancelling');
    if (rec.engineJobId !== null) this.sendCancel(rec);
    return true;
  }

  retry(id: string): QueueJob {
    const rec = this.find(id);
    if (!canTransition(rec.state, 'pending')) {
      throw new QueueError('INVALID_TRANSITION', `cannot retry a ${rec.state} job`);
    }
    Object.assign(rec, {
      progress: 0,
      eta: null,
      error: null,
      warnings: [],
      logLines: [],
      engineJobId: null,
      cancelRequested: false,
      startedAt: null,
      finishedAt: null,
    });
    this.move(rec, 'pending');
    this.paused = false;
    this.pump();
    return toView(rec);
  }

  /** Restored pending jobs wait until the user resumes (or enqueues something new). */
  resume(): void {
    this.paused = false;
    this.pump();
  }

  /** Loads a project's persisted jobs once; an interrupted active job becomes failed (INTERRUPTED), never done. */
  async restore(project: string): Promise<QueueSnapshot> {
    let p = this.restoring.get(project);
    if (!p) {
      p = this.loadProject(project);
      this.restoring.set(project, p);
    }
    await p;
    return this.list(project);
  }

  async flush(): Promise<void> {
    await this.chain;
  }

  /** Stops listening; unfinished jobs stay persisted as they were (restored as INTERRUPTED). */
  async shutdown(): Promise<void> {
    if (this.closed) return;
    for (const p of new Set(this.recs.map((r) => r.project))) this.persist(p);
    this.closed = true;
    this.off();
    this.listeners.clear();
    await this.flush();
  }

  private async loadProject(project: string): Promise<void> {
    let raw: unknown = null;
    try {
      raw = await this.deps.store.load(project);
    } catch {
      raw = null;
    }
    let changed = false;
    let pending = false;
    for (const rec of parsePersisted(raw, project)) {
      if (this.recs.some((r) => r.id === rec.id)) continue;
      if (rec.state === 'running' || rec.state === 'cancelling') {
        rec.state = 'failed';
        rec.error = {
          code: 'INTERRUPTED',
          message: 'the application closed before this render finished',
        };
        rec.finishedAt = this.now();
        this.addLog(rec, '[interrupted] the application closed before this render finished');
        changed = true;
      }
      pending = pending || rec.state === 'pending';
      this.recs.push(rec);
    }
    if (pending) this.paused = true;
    if (changed) this.persist(project);
  }

  private find(id: string): Rec {
    const r = this.recs.find((x) => x.id === id);
    if (!r) throw new QueueError('JOB_NOT_FOUND', `unknown render job ${id}`);
    return r;
  }

  private pump(): void {
    if (this.closed || this.paused || this.active) return;
    const next = this.recs.find((r) => r.state === 'pending');
    if (!next) return;
    this.active = next; // set synchronously: this is what keeps the queue serial
    void this.run(next);
  }

  private async run(rec: Rec): Promise<void> {
    this.move(rec, 'running', { startedAt: this.now(), progress: 0, eta: null });
    this.early.length = 0;
    this.starting = true;
    try {
      if (!this.deps.dirExists(rec.payload.outputDir)) {
        throw new QueueError('OUTPUT_DIR_MISSING', `output folder not found: ${rec.payload.outputDir}`);
      }
      const res = await this.deps.rpc.request('render', renderParams(rec));
      const id = isObj(res) ? res['jobId'] : undefined;
      if (!isStr(id)) throw new QueueError('BAD_RESPONSE', 'the render call returned no job id');
      rec.engineJobId = id;
    } catch (err) {
      this.starting = false;
      if (this.closed) return;
      if (rec.cancelRequested) this.finish(rec, 'cancelled');
      else this.fail(rec, errInfo(err));
      return;
    }
    this.starting = false;
    if (this.closed) return;
    // Events can arrive in the same chunk as the response, before this continuation: replay them.
    for (const e of this.early.splice(0)) this.onEvent(e);
    if (this.active === rec && rec.cancelRequested) this.sendCancel(rec);
  }

  private onEvent(e: SidecarEvent): void {
    const rec = this.active;
    if (this.closed || !rec || typeof e.jobId !== 'string') return;
    if (rec.engineJobId === null) {
      if (this.starting && this.early.length < 1000) this.early.push(e);
      return;
    }
    if (e.jobId !== rec.engineJobId) return; // late event of an earlier job
    const msg = typeof e['message'] === 'string' ? e['message'] : '';
    switch (e.event) {
      case 'progress': {
        const pct = num(e['pct']);
        if (pct !== null) rec.progress = Math.max(rec.progress, Math.min(100, pct));
        rec.eta = num(e['eta']);
        this.emit(rec, rec.state);
        return;
      }
      case 'log':
        this.addLog(rec, msg);
        return;
      case 'warning':
        if (msg && !rec.warnings.includes(msg) && rec.warnings.length < 50) rec.warnings.push(msg);
        this.addLog(rec, `[warning] ${msg}`);
        return;
      case 'error': {
        const code = typeof e['code'] === 'string' ? e['code'] : 'RENDER_FAILED';
        rec.error = { code, message: msg || code };
        this.addLog(rec, `[error] ${code}: ${msg}`);
        const d = e['details'];
        if (isObj(d) && typeof d['traceback'] === 'string') {
          this.addLog(rec, d['traceback'].slice(-MAX_LOG_CHARS));
        }
        return;
      }
      case 'state':
        this.onState(rec, e['state']);
        return;
    }
  }

  private onState(rec: Rec, s: unknown): void {
    if (s === 'done') {
      this.finish(rec, 'done', { progress: 100, eta: null });
    } else if (s === 'cancelled' || (s === 'error' && rec.error?.code === 'CANCELLED')) {
      rec.error = null; // a cancellation is never a failure
      this.finish(rec, 'cancelled');
    } else if (s === 'error') {
      rec.error = rec.error ?? { code: 'RENDER_FAILED', message: 'the render failed without details' };
      this.finish(rec, 'failed');
    }
  }

  private fail(rec: Rec, info: { code: string; message: string; details?: unknown }): void {
    rec.error = { code: info.code, message: info.message };
    this.addLog(rec, `[error] ${info.code}: ${info.message}`);
    if (info.details !== undefined) this.addLog(rec, JSON.stringify(info.details));
    this.finish(rec, 'failed');
  }

  private finish(rec: Rec, to: RenderJobState, patch: Partial<Pick<Rec, 'progress' | 'eta'>> = {}): void {
    this.move(rec, to, { finishedAt: this.now(), ...patch });
    if (this.active === rec) this.active = null;
    this.pump();
  }

  private sendCancel(rec: Rec): void {
    this.deps.rpc
      .request('cancel', { jobId: rec.engineJobId })
      .catch((err: unknown) => this.addLog(rec, `[cancel] ${errInfo(err).message}`));
  }

  private move(
    rec: Rec,
    to: RenderJobState,
    patch: Partial<Pick<Rec, 'startedAt' | 'finishedAt' | 'progress' | 'eta'>> = {},
  ): void {
    if (!canTransition(rec.state, to)) {
      throw new QueueError('INVALID_TRANSITION', `${rec.state} -> ${to}`);
    }
    const prev = rec.state;
    rec.state = to;
    Object.assign(rec, patch);
    this.persist(rec.project);
    this.emit(rec, prev);
  }

  private addLog(rec: Rec, line: string): void {
    rec.logLines.push(line.slice(0, MAX_LOG_CHARS));
    if (rec.logLines.length > MAX_LOG_LINES) rec.logLines.splice(0, rec.logLines.length - MAX_LOG_LINES);
  }

  private emit(rec: Rec, prev: RenderJobState | null): void {
    for (const l of [...this.listeners]) {
      try {
        l(toView(rec), prev);
      } catch {
        /* a failing listener must never break the queue */
      }
    }
  }

  private persist(project: string): void {
    const mine = this.recs.filter((r) => r.project === project);
    const finished = mine.filter((r) => isFinal(r.state)).slice(-MAX_FINISHED);
    const jobs = mine.filter((r) => !isFinal(r.state) || finished.includes(r)).map(toPersisted);
    const data = { version: QUEUE_FORMAT_VERSION, project, jobs };
    this.chain = this.chain.then(() => this.deps.store.save(project, data)).catch(() => undefined);
  }
}
