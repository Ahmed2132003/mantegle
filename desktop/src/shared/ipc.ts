// IPC contracts shared by main, preload and renderer. Types, constants and tiny pure helpers only (no I/O).

/** Channel-name constants. */
export const IPC_CHANNELS = {
  rpcInvoke: 'mantegle:rpc:invoke',
  sidecarEvent: 'mantegle:sidecar:event',
  sidecarLog: 'mantegle:sidecar:log',
  sidecarLogs: 'mantegle:sidecar:logs',
} as const;

/** protocol_version this client speaks (docs/RPC.md). */
export const PROTOCOL_VERSION = 1;

type Obj = Record<string, unknown>;
type Job = Obj | string;
interface Cache {
  cache_dir?: string;
}

/** Every method of the docs/RPC.md table. Fields the doc leaves as `...` are loosely typed. */
export interface RpcMethods {
  hello: {
    params: void;
    result: {
      name: string;
      version: string;
      protocol_version: number;
      capabilities: unknown;
      methods: unknown;
      ffmpeg: unknown;
    };
  };
  list_templates: { params: { include_saved?: boolean }; result: { templates: unknown[] } };
  get_manifest: { params: { template_id: number | string }; result: Obj };
  get_schema: {
    params: { template_id?: number | 'job' | 'saved_template' };
    result: { template_id: number | string; schema: unknown };
  };
  validate: { params: { job: Job }; result: { valid: boolean; issues: unknown[] } };
  probe: {
    params: { path: string } & Cache;
    result: {
      w: number;
      h: number;
      fps: number;
      fps_num: number;
      fps_den: number;
      duration: number;
      audio: unknown;
    };
  };
  make_proxy: { params: { src: string; height?: number } & Cache; result: Obj };
  thumbnails: { params: { src: string; n: number; height?: number } & Cache; result: Obj };
  waveform: { params: { src: string; buckets?: number } & Cache; result: Obj };
  export_timeline: { params: { job: Job } & Cache; result: Obj };
  render_still: {
    params: { job: Job; t: number; out_path: string } & Cache;
    result: { path: string };
  };
  render_preview: {
    params: { job: Job; t0: number; t1: number; scale: number } & Cache;
    result: Obj;
  };
  render: {
    params: { job: Job };
    result: { jobId: string; state: 'queued'; position: number };
  };
  cancel: {
    params: { jobId: string };
    result: { jobId: string; state: string; cancelled: boolean };
  };
}
export type RpcMethodName = keyof RpcMethods;

/** Fixed allowlist: the only methods the renderer may invoke. */
export const RPC_METHODS = [
  'hello',
  'list_templates',
  'get_manifest',
  'get_schema',
  'validate',
  'probe',
  'make_proxy',
  'thumbnails',
  'waveform',
  'export_timeline',
  'render_still',
  'render_preview',
  'render',
  'cancel',
] as const satisfies readonly RpcMethodName[];

export function isRpcMethod(value: unknown): value is RpcMethodName {
  return typeof value === 'string' && (RPC_METHODS as readonly string[]).includes(value);
}

export interface RpcErrorInfo {
  code: string;
  message: string;
  details?: unknown;
}
/** What crosses IPC: errors are data, so they survive structured cloning. */
export type RpcOutcome<T> = { ok: true; result: T } | { ok: false; error: RpcErrorInfo };

/** Async sidecar message (docs/RPC.md: never has `id`). */
export interface SidecarEvent {
  event: string;
  jobId?: string;
  [key: string]: unknown;
}
export interface EventFilter {
  events?: readonly string[];
  jobId?: string;
}
export function matchesEventFilter(e: SidecarEvent, filter?: EventFilter): boolean {
  if (!filter) return true;
  if (filter.events && !filter.events.includes(e.event)) return false;
  return filter.jobId === undefined || e.jobId === filter.jobId;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface SidecarLogEntry {
  seq: number;
  ts: number;
  level: LogLevel;
  source: 'manager' | 'stderr' | 'protocol';
  message: string;
}

/** Read-only API exposed by the preload script as `window.mantegle`. */
export interface MantegleApi {
  readonly platform: NodeJS.Platform;
  readonly rpc: {
    invoke<M extends RpcMethodName>(
      method: M,
      params?: RpcMethods[M]['params'],
    ): Promise<RpcOutcome<RpcMethods[M]['result']>>;
  };
  onEvent(listener: (event: SidecarEvent) => void, filter?: EventFilter): () => void;
  onLog(listener: (entry: SidecarLogEntry) => void): () => void;
  getLogs(): Promise<SidecarLogEntry[]>;
}

declare global {
  interface Window {
    mantegle?: MantegleApi;
  }
}
