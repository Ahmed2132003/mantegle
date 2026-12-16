import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { PROTOCOL_VERSION, matchesEventFilter } from '../shared/ipc';
import type {
  EventFilter,
  LogLevel,
  RpcErrorInfo,
  RpcMethods,
  SidecarEvent,
  SidecarLogEntry,
} from '../shared/ipc';

// No electron imports on purpose: the manager is unit-tested under plain node.

export type SidecarHello = RpcMethods['hello']['result'];
export type SidecarStatus = 'stopped' | 'starting' | 'ready' | 'restarting' | 'failed';

export class SidecarError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SidecarError';
  }
}

/** The sidecar answered with `{"error": {...}}`. */
export class RpcError extends SidecarError {
  constructor(readonly info: RpcErrorInfo) {
    super(info.code, info.message);
    this.name = 'RpcError';
  }
}

/** NDJSON framing: UTF-8 safe, handles arbitrary chunk boundaries and many lines per chunk. */
export class NdjsonFramer {
  overflows = 0;
  private buf = '';
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly maxLine = 16 * 1024 * 1024) {}

  push(chunk: Buffer | string): string[] {
    this.buf += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const cut = this.buf.lastIndexOf('\n');
    let lines: string[] = [];
    if (cut >= 0) {
      lines = this.buf.slice(0, cut).split('\n');
      this.buf = this.buf.slice(cut + 1);
    }
    if (this.buf.length > this.maxLine) {
      this.buf = '';
      this.overflows += 1;
    }
    return lines;
  }

  flush(): string[] {
    const rest = this.buf + this.decoder.end();
    this.buf = '';
    return rest ? [rest] : [];
  }
}

export interface SidecarOptions {
  pythonPath: string;
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onLog?: (entry: SidecarLogEntry) => void;
  requestTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  stopGraceMs?: number;
  maxRestarts?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** The restart counter resets only after the sidecar stayed up this long. */
  stableMs?: number;
  maxLogEntries?: number;
}

const DEFAULTS = {
  requestTimeoutMs: 30_000,
  handshakeTimeoutMs: 10_000,
  stopGraceMs: 2_000,
  maxRestarts: 5,
  backoffBaseMs: 500,
  backoffMaxMs: 15_000,
  stableMs: 10_000,
  maxLogEntries: 500,
};

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class SidecarManager {
  private cfg: typeof DEFAULTS & SidecarOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private state: SidecarStatus = 'stopped';
  private hello: SidecarHello | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private readonly logs: SidecarLogEntry[] = [];
  private seq = 0;
  private readonly listeners = new Set<{ fn: (e: SidecarEvent) => void; filter?: EventFilter }>();
  private startPromise: Promise<SidecarHello> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private restarts = 0;
  private stopping = false;
  private autoRestart = false;
  private fatal = false;

  constructor(opts: SidecarOptions) {
    this.cfg = { ...DEFAULTS, ...opts };
  }

  /** P53: a setting the engine reads from its environment (an ffmpeg path, a cache folder). It takes effect on the next
   * start: stop() then start() re-spawns with this environment, and the manager, its listeners and its queue stay the same. */
  setLaunchEnv(env: NodeJS.ProcessEnv): void {
    this.cfg = { ...this.cfg, env };
  }

  get status(): SidecarStatus {
    return this.state;
  }
  get pid(): number | null {
    return this.child?.pid ?? null;
  }
  get pendingCount(): number {
    return this.pending.size;
  }
  getLogs(): SidecarLogEntry[] {
    return [...this.logs];
  }

  /** Subscribe to sidecar events; returns an unsubscribe function. */
  onEvent(fn: (e: SidecarEvent) => void, filter?: EventFilter): () => void {
    const entry = { fn, filter };
    this.listeners.add(entry);
    return () => {
      this.listeners.delete(entry);
    };
  }

  /** Spawn + hello handshake. Idempotent: never creates a second child. */
  start(): Promise<SidecarHello> {
    if (this.state === 'ready' && this.hello) return Promise.resolve(this.hello);
    if (this.startPromise) return this.startPromise;
    if (this.child || this.restartTimer) {
      return Promise.reject(new SidecarError('BUSY', 'sidecar is restarting'));
    }
    this.stopping = false;
    this.fatal = false;
    this.autoRestart = false;
    this.restarts = 0;
    this.setStatus('starting');
    this.startPromise = this.launch().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  request<T = unknown>(
    method: string,
    params?: object,
    timeoutMs: number = this.cfg.requestTimeoutMs,
  ): Promise<T> {
    if (this.state !== 'ready') {
      return Promise.reject(new SidecarError('NOT_READY', `sidecar is ${this.state}`));
    }
    return this.call<T>(method, params, timeoutMs);
  }

  /** Intentional shutdown: EOF on stdin (docs/RPC.md), kill after the grace period, no restart. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.autoRestart = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (this.stableTimer) clearTimeout(this.stableTimer);
    const child = this.child;
    if (child) {
      await new Promise<void>((resolve) => {
        const killer = setTimeout(() => child.kill(), this.cfg.stopGraceMs);
        child.once('close', () => {
          clearTimeout(killer);
          resolve();
        });
        try {
          child.stdin.end();
        } catch {
          /* stdin already closed */
        }
      });
    }
    this.rejectAll(new SidecarError('SHUTDOWN', 'sidecar stopped'));
    this.setStatus('stopped');
  }

  private launch(): Promise<SidecarHello> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.cfg.pythonPath, [...(this.cfg.args ?? [])], {
        cwd: this.cfg.cwd,
        env: this.cfg.env ?? process.env,
        windowsHide: true,
      });
    } catch (err) {
      this.setStatus('failed');
      return Promise.reject(new SidecarError('SPAWN_FAILED', String(err)));
    }
    this.child = child;
    const out = new NdjsonFramer();
    const errFramer = new NdjsonFramer();
    const logErr = (line: string) => {
      if (line.trim()) this.addLog('warn', 'stderr', line.slice(0, 2000));
    };
    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of out.push(chunk)) this.onLine(line);
      if (out.overflows) {
        out.overflows = 0;
        this.addLog('warn', 'protocol', 'oversized sidecar line dropped');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      for (const line of errFramer.push(chunk)) logErr(line);
    });
    child.stdin.on('error', () => {
      /* EPIPE after exit: the close handler reports it */
    });
    child.on('error', (err) => this.addLog('error', 'manager', `sidecar error: ${err.message}`));
    child.on('close', (code, signal) => {
      for (const line of out.flush()) this.onLine(line);
      for (const line of errFramer.flush()) logErr(line);
      this.onExit(child, `exited (code ${String(code)}${signal ? `, signal ${signal}` : ''})`);
    });
    if (child.pid === undefined) {
      this.onExit(child, 'could not be started', 'SPAWN_FAILED');
      return Promise.reject(
        new SidecarError('SPAWN_FAILED', `cannot start ${this.cfg.pythonPath}`),
      );
    }
    return this.call<SidecarHello>('hello', {}, this.cfg.handshakeTimeoutMs).then(
      (hello) => {
        const version = (hello as Partial<SidecarHello> | null)?.protocol_version;
        if (version !== PROTOCOL_VERSION) {
          this.fatal = true;
          this.addLog('error', 'manager', `protocol mismatch: sidecar ${String(version)}`);
          child.kill();
          throw new SidecarError(
            'PROTOCOL_MISMATCH',
            `sidecar speaks protocol ${String(version)}, expected ${PROTOCOL_VERSION}`,
          );
        }
        if (child !== this.child) {
          throw new SidecarError('SIDECAR_EXITED', 'sidecar exited during handshake');
        }
        this.hello = hello;
        this.autoRestart = true;
        this.setStatus('ready');
        this.stableTimer = setTimeout(() => {
          this.restarts = 0;
        }, this.cfg.stableMs);
        this.stableTimer.unref();
        return hello;
      },
      (err: unknown) => {
        if (child === this.child) child.kill();
        throw err;
      },
    );
  }

  private onExit(child: ChildProcessWithoutNullStreams, reason: string, code = 'SIDECAR_EXITED') {
    if (child !== this.child) return;
    this.child = null;
    this.hello = null;
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.rejectAll(new SidecarError(code, `sidecar ${reason}`));
    this.addLog(this.stopping ? 'info' : 'error', 'manager', `sidecar ${reason}`);
    if (this.stopping) this.setStatus('stopped');
    else if (this.autoRestart && !this.fatal) this.scheduleRestart();
    else this.setStatus('failed');
  }

  private scheduleRestart(): void {
    if (this.restarts >= this.cfg.maxRestarts) {
      this.addLog('error', 'manager', `giving up after ${this.restarts} restarts`);
      this.setStatus('failed');
      return;
    }
    const delay = Math.min(this.cfg.backoffBaseMs * 2 ** this.restarts, this.cfg.backoffMaxMs);
    this.restarts += 1;
    this.addLog('warn', 'manager', `restart #${this.restarts} in ${delay} ms`);
    this.setStatus('restarting');
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.stopping || this.child) return;
      this.launch().catch(() => undefined); // failure is logged; onExit schedules the next try
    }, delay);
  }

  private call<T>(method: string, params: object | undefined, timeoutMs: number): Promise<T> {
    const child = this.child;
    if (!child || !child.stdin.writable) {
      return Promise.reject(new SidecarError('NOT_RUNNING', 'sidecar is not running'));
    }
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++;
      const line = JSON.stringify(params === undefined ? { id, method } : { id, method, params });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new SidecarError('TIMEOUT', `${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      child.stdin.write(line + '\n', (err) => {
        const p = this.pending.get(id);
        if (!err || !p) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new SidecarError('WRITE_FAILED', err.message));
      });
    });
  }

  private rejectAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private onLine(raw: string): void {
    const line = raw.trim();
    if (!line) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      this.addLog('warn', 'protocol', `invalid JSON line ignored (${line.length} chars)`);
      return;
    }
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
      this.addLog('warn', 'protocol', 'non-object message ignored');
      return;
    }
    const m = msg as Record<string, unknown>;
    if (typeof m['event'] === 'string' && m['id'] === undefined) {
      this.dispatch(m as SidecarEvent);
      return;
    }
    const id = m['id'];
    const p = typeof id === 'number' ? this.pending.get(id) : undefined;
    if (!p || typeof id !== 'number') {
      const info = m['error'] as Partial<RpcErrorInfo> | undefined;
      this.addLog(
        'warn',
        'protocol',
        id === null || id === undefined
          ? `protocol error from sidecar: ${String(info?.code)}`
          : `unknown or late response id ${String(id)} ignored`,
      );
      return;
    }
    clearTimeout(p.timer);
    this.pending.delete(id);
    const e = m['error'];
    if (e && typeof e === 'object') {
      const info = e as Partial<RpcErrorInfo>;
      p.reject(
        new RpcError({
          code: String(info.code ?? 'INTERNAL'),
          message: String(info.message ?? ''),
          details: info.details,
        }),
      );
    } else {
      p.resolve(m['result']);
    }
  }

  private dispatch(e: SidecarEvent): void {
    for (const l of [...this.listeners]) {
      if (!matchesEventFilter(e, l.filter)) continue;
      try {
        l.fn(e);
      } catch (err) {
        this.addLog('error', 'manager', `event listener threw: ${String(err)}`);
      }
    }
  }

  private setStatus(s: SidecarStatus): void {
    if (this.state === s) return;
    this.state = s;
    this.addLog('info', 'manager', `status: ${s}`);
  }

  private addLog(level: LogLevel, source: SidecarLogEntry['source'], message: string): void {
    const entry: SidecarLogEntry = { seq: ++this.seq, ts: Date.now(), level, source, message };
    this.logs.push(entry);
    if (this.logs.length > this.cfg.maxLogEntries) {
      this.logs.splice(0, this.logs.length - this.cfg.maxLogEntries);
    }
    try {
      this.cfg.onLog?.(entry);
    } catch {
      /* a failing log sink must never break the transport */
    }
  }
}
