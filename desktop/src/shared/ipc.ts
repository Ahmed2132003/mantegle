// IPC contracts shared by main, preload and renderer. Types, constants and tiny pure helpers only (no I/O).

/** Channel-name constants. */
export const IPC_CHANNELS = {
  rpcInvoke: 'mantegle:rpc:invoke',
  sidecarEvent: 'mantegle:sidecar:event',
  sidecarLog: 'mantegle:sidecar:log',
  sidecarLogs: 'mantegle:sidecar:logs',
  projectInvoke: 'mantegle:project:invoke',
  menuCommand: 'mantegle:menu:command',
  menuPopup: 'mantegle:menu:popup',
  queueInvoke: 'mantegle:queue:invoke',
  queueEvent: 'mantegle:queue:event',
  cloudInvoke: 'mantegle:cloud:invoke',
  settingsInvoke: 'mantegle:settings:invoke',
} as const;

/** Cloud sync (P51B): the renderer asks, the main process packages and talks to the server. */
export type CloudRequest =
  | { action: 'push'; folder: string; projectId: string; version: number }
  | { action: 'open'; projectId: string; into: string }
  | { action: 'import'; folder: string; version?: number };

export type CloudOutcome =
  | { kind: 'pushed'; projectId: string; version: number }
  | { kind: 'imported'; projectId: string; version: number; name: string }
  | { kind: 'conflict'; projectId: string; version: number; copyId: string; detail: string }
  | { kind: 'failed'; status: number; detail: string };

/** P53: the app's settings document. Off by default: no telemetry, and no update feed means no update request at all. */
export interface AppSettings {
  version: number;
  language: 'auto' | 'ar' | 'en';
  cacheDir: string;
  cacheLimitMb: number;
  ffmpegPath: string;
  modelsDir: string;
  encoder: string;
  telemetry: boolean;
  updateFeedUrl: string;
  firstRunDone: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  version: 1,
  language: 'auto',
  cacheDir: '',
  cacheLimitMb: 0,
  ffmpegPath: '',
  modelsDir: '',
  encoder: '',
  telemetry: false,
  updateFeedUrl: '',
  firstRunDone: false,
};

export interface SettingsResult {
  settings: AppSettings;
  /** What had to be replaced while reading or writing (never fatal). */
  issues: string[];
}

export interface SettingsMethods {
  get: { params: void; result: SettingsResult };
  save: { params: { settings: AppSettings }; result: SettingsResult };
  /** How much the cache folder holds right now. */
  cacheSize: { params: { dir: string }; result: { bytes: number; files: number } };
  /** Empty a cache folder the app owns; anything else comes back `cleared: false` with the reason. */
  clearCache: { params: { dir: string }; result: { cleared: boolean; reason?: string } };
  /** Write a diagnostic bundle (versions, sanitised settings, logs) to a file the user picks; null = cancelled. */
  diagnostics: { params: void; result: { path: string | null } };
  /** Ask the configured feed once. Off unless an https feed is set; never downloads. */
  updateCheck: { params: void; result: { enabled: boolean; available: string | null; error: string | null } };
}
export type SettingsMethodName = keyof SettingsMethods;
export const SETTINGS_METHODS = ['get', 'save', 'cacheSize', 'clearCache', 'diagnostics', 'updateCheck'] as const satisfies readonly SettingsMethodName[];
export function isSettingsMethod(value: unknown): value is SettingsMethodName {
  return typeof value === 'string' && (SETTINGS_METHODS as readonly string[]).includes(value);
}

/** Exposed by the preload script as `window.mantegleSettings`. */
export interface MantegleSettingsApi {
  invoke<M extends SettingsMethodName>(
    method: M,
    params?: SettingsMethods[M]['params'],
  ): Promise<RpcOutcome<SettingsMethods[M]['result']>>;
}

/** protocol_version this client speaks (docs/RPC.md). */
export const PROTOCOL_VERSION = 1;

type Obj = Record<string, unknown>;

/** One row of `list_templates`; a saved style also carries the file `path` and `saved: true`. */
export interface TemplateEntry {
  id: number | string;
  name: string;
  desc?: string;
  coming_soon?: boolean;
  saved?: boolean;
  path?: string;
  status?: string;
  issues?: unknown[];
  [key: string]: unknown;
}

/** P52: a brand kit file (`format: "mtbrand"`). Colours are hex; fonts are file names. */
export interface BrandKit {
  format: 'mtbrand';
  format_version: 1;
  name: string;
  role?: string;
  tagline?: string;
  colours?: Record<string, string>;
  fonts?: Record<string, string>;
  logo?: string;
}
/** One token the engine placed, and where in the job it landed. */
export interface BrandPlacement {
  token: string;
  path: string;
  value: string;
  scope: string;
}
/** One pack already installed under the project's `packs` folder. */
export interface InstalledPack {
  folder: string;
  name: string;
  version: unknown;
  license: string;
  notes?: string;
  /** `path` is the member inside the pack (`styles/Orange.json`), which is what packs_save_style takes. */
  styles: { name: string; path: string }[];
  fonts: string[];
  images: string[];
  error: string | null;
}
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
      /** P53: the paths actually in use, and what the first-run wizard reports. */
      ffmpeg_path?: string | null;
      ffprobe_path?: string | null;
      raqm?: boolean;
      arabic_mode?: string;
    };
  };
  probe_stabilisation: { params: void; result: { available: boolean; reason: 'ffmpeg_missing' | 'filters_missing' | null } };
  list_templates: { params: { include_saved?: boolean }; result: { templates: TemplateEntry[] } };
  get_manifest: { params: { template_id: number | string }; result: Obj };
  get_schema: {
    params: { template_id?: number | 'job' | 'saved_template' };
    result: { template_id: number | string; schema: unknown };
  };
  validate: { params: { job: Job }; result: { valid: boolean; issues: unknown[] } };
  migrate_job: {
    params: { job: Obj };
    result: { job: Obj; from_version: number; to_version: number; migrated: boolean };
  };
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
  /** `progressId` (optional) is echoed in the {event:'progress'} events of the call (docs/RPC.md). */
  make_proxy: {
    params: { src: string; height?: number; progressId?: string } & Cache;
    result: Obj;
  };
  thumbnails: {
    params: { src: string; n: number; height?: number; progressId?: string } & Cache;
    result: Obj;
  };
  waveform: {
    params: { src: string; buckets?: number; progressId?: string } & Cache;
    result: Obj;
  };
  export_timeline: { params: { job: Job } & Cache; result: Obj };
  render_still: {
    params: { job: Job; t: number; out_path: string } & Cache;
    result: { path: string };
  };
  render_timeline_proxy: {
    params: { job: Job; previewId: string; progressId?: string } & Cache;
    result: { path: string; w: number; h: number; fps: number; duration: number; cached: boolean };
  };
  render_preview: {
    params: { job: Job; t0: number; t1: number; scale: number } & Cache;
    result: Obj;
  };
  render: {
    params: { job: Job; preset?: string; encoder?: string; best_quality?: boolean; export?: Obj };
    result: { jobId: string; state: 'queued'; position: number };
  };
  cancel: {
    params: { jobId: string };
    result: { jobId: string; state: string; cancelled: boolean };
  };
  get_saved_template: {
    params: { path: string };
    result: { template: Obj; manifest: Obj; issues: unknown[] };
  };
  save_template: {
    params: { name: string; template: Obj; overwrite?: boolean };
    result: { path: string; status: string; issues: unknown[] };
  };
  list_fonts: { params: void; result: { fonts: unknown[] } };
  /** P52: a brand kit file, validated by the engine. */
  brand_read: { params: { path: string }; result: { brand: BrandKit; path: string } };
  /** P52: the brand put into the job through its template's manifest; `skipped` names the tokens that template cannot take. */
  apply_brand: {
    params: { job: Job; brand: BrandKit | string; template_id?: number | string };
    result: { job: Obj; applied: BrandPlacement[]; skipped: string[]; brand_path: string | null };
  };
  /** P52: installed packs under `dir` (reads `<dir>/<pack>/pack.json`, extracts nothing). */
  packs_list: { params: { dir: string }; result: { dir: string; packs: InstalledPack[] } };
  /** P52: validate a pack and extract all of it into `into`; a refused pack writes nothing. */
  packs_install: {
    params: { path: string; into: string };
    result: {
      path: string;
      into: string;
      name: string;
      version: unknown;
      license: string;
      notes: string;
      styles: { name: string; template: unknown }[];
      files: string[];
    };
  };
  /** P52: one installed style -> a saved style in the gallery (templates/<name>.json). */
  packs_save_style: {
    params: { pack_dir: string; style: string; name?: string; overwrite?: boolean };
    result: { path: string; status: string; issues: unknown[] };
  };
  /** P52: write a pack from saved styles (`styles` = saved-style paths) and a licence. */
  packs_export: {
    params: { path: string; name: string; styles: string[]; license: string; version?: number; notes?: string; fonts?: string[]; images?: string[] };
    result: { path: string; document: Obj };
  };
  /** P21 */
  list_presets: {
    params: void;
    result: { presets: ExportPreset[]; encoders: string[]; default_encoder: string };
  };
  /** P21 (slow: runs one-frame test encodes; cached per process) */
  probe_encoders: {
    params: { refresh?: boolean };
    result: {
      ffmpeg: boolean;
      platform: string;
      encoders: EncoderProbe[];
      usable: string[];
      best: string | null;
      error: string | null;
    };
  };
  /** Needs the persistent `cache_dir` to keep models (docs/RPC.md). */
  list_models: {
    params: Cache;
    result: {
      models: { name: string; size_mb: number; installed: boolean; path: string | null }[];
      models_dir: string;
      ai_installed: boolean;
    };
  };
  /** Slow: streams {event:'progress'|'log', jobId:'req-<id>'}; cancel with `cancel`. */
  download_model: {
    params: { model: string } & Cache;
    result: {
      model: string;
      path: string;
      size_mb: number;
      installed: boolean;
      already_installed: boolean;
    };
  };
  /** Slow: same events as download_model. Never downloads (MODEL_NOT_INSTALLED). */
  transcribe: {
    params: {
      media: string;
      language?: 'auto' | 'ar' | 'en';
      model?: string;
      device?: 'auto' | 'cpu' | 'cuda';
      word_timestamps?: boolean;
      initial_prompt?: string;
      out_dir?: string;
    } & Cache;
    result: {
      words_path: string;
      srt_path: string;
      language: string;
      duration: number;
      model: string;
      n_words: number;
    };
  };
  /** P29/P30: silence and filler cut suggestions (slow: decodes the whole track). */
  suggest_cuts: {
    params: { path: string; words?: string; params?: Obj; fillers?: Obj } & Cache;
    result: Obj;
  };
  /** P31: face track over one clip (slow: one decode pass; OpenCV is optional). */
  track_reframe: {
    params: { path: string; sample_fps?: number; smooth?: Obj };
    result: Obj;
  };
  /** P35: b-roll suggestions from the transcript (the local provider touches no network). */
  suggest_broll: {
    params: { words?: Obj | string; srt?: string; provider?: Obj; per_cue?: number };
    result: Obj;
  };
  /** P35: downloads one candidate into the project cache and records its attribution. */
  download_broll: {
    params: { candidate: Obj } & Cache;
    result: { file: string; record: Obj };
  };
  /** P32: punch-in zoom suggestions (cheap unless audio peaks are requested). */
  suggest_zoom: {
    params: { words?: string | Obj; media?: string; strength?: string; audio?: boolean; duration?: number };
    result: Obj;
  };
}
export type RpcMethodName = keyof RpcMethods;

/** Fixed allowlist: the only methods the renderer may invoke. */
export const RPC_METHODS = [
  'hello',
  'list_templates',
  'probe_stabilisation',
  'get_manifest',
  'get_schema',
  'validate',
  'migrate_job',
  'probe',
  'make_proxy',
  'thumbnails',
  'waveform',
  'export_timeline',
  'render_still',
  'render_preview',
  'render_timeline_proxy',
  'render',
  'cancel',
  'get_saved_template',
  'save_template',
  'list_fonts',
  'brand_read',
  'apply_brand',
  'packs_list',
  'packs_install',
  'packs_export',
  'packs_save_style',
  'list_presets',
  'probe_encoders',
  'list_models',
  'download_model',
  'transcribe',
  'suggest_cuts',
  'track_reframe',
  'suggest_zoom',
  'suggest_broll',
  'download_broll',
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

/** .mtproj project.json format version (bump together with a step in main/project/format.ts). */
export const PROJECT_FORMAT_VERSION = 1;
/** Job schema_version this client can open; mirrors mt.engine.schema.SCHEMA_VERSION. */
export const ENGINE_SCHEMA_VERSION = 1;

/** `path` is relative to the .mtproj folder (posix separators, '' = none); `originalPath` is absolute (relink fallback). */
export interface MediaEntry {
  id: string;
  path: string;
  originalPath: string;
}
export interface ProjectData {
  version: number;
  job: Obj;
  ui: Obj;
  media: MediaEntry[];
}
export interface MediaStatus {
  id: string;
  status: 'ok' | 'missing';
  resolved: string | null;
}
export interface OpenResult {
  folder: string;
  project: ProjectData;
  media: MediaStatus[];
  warnings: string[];
  migrated: boolean;
  /** Set when a snapshot newer than project.json exists; project.json stays untouched until it is applied. */
  recovery?: RecoverySnapshot;
}
export interface SaveResult {
  folder: string;
  project: ProjectData;
}
/** An autosave snapshot written after project.json (see ProjectService.writeRecovery). */
export interface RecoverySnapshot {
  savedAt: number;
  project: ProjectData;
}
export interface RecentProject {
  path: string;
  name: string;
  openedAt: number;
  exists: boolean;
}

/** Import preference: 'copy' puts a copy under <project>/media, 'link' references the original file in place. */
export type ImportMode = 'copy' | 'link';
export interface ImportSkip {
  path: string;
  code: 'DUPLICATE' | 'NOT_FOUND' | 'NOT_A_FILE' | 'COPY_FAILED';
  message: string;
  /** DUPLICATE: id of the entry that already holds this file. */
  id?: string;
}
/** `project` already contains the new entries; `imported` lists their ids (ids derive from the source path). */
export interface ImportResult {
  project: ProjectData;
  imported: string[];
  skipped: ImportSkip[];
}

/** Generated cache of one removed media item: its source file and the asset files the renderer knows (main/project/cacheCleanup.ts). */
export interface CacheCleanupItem {
  source: string;
  files: string[];
}

export function emptyProject(): ProjectData {
  return {
    version: PROJECT_FORMAT_VERSION,
    job: { schema_version: ENGINE_SCHEMA_VERSION },
    ui: {},
    media: [],
  };
}

/** Project IPC (separate channel from RPC). A null result = the user cancelled a dialog. */
export interface ProjectMethods {
  create: { params: { path?: string; project?: ProjectData }; result: OpenResult | null };
  open: { params: { path?: string }; result: OpenResult | null };
  save: { params: { project: ProjectData }; result: SaveResult };
  saveAs: { params: { project: ProjectData; path?: string }; result: SaveResult | null };
  recent: { params: void; result: RecentProject[] };
  checkMedia: { params: { project: ProjectData }; result: MediaStatus[] };
  relink: { params: { project: ProjectData; id: string; path: string }; result: ProjectData };
  /** Native multi-file dialog; null = cancelled. */
  pickMedia: { params: void; result: string[] | null };
  importLut: { params: { folder: string }; result: { path: string } | null };
  /** A filtered open dialog; null = cancelled. `kind` picks the filter in the main process, so the renderer cannot ask for any file. */
  pickFile: { params: { kind: 'pack' | 'brand' | 'image' | 'folder'; title?: string }; result: string | null };
  importBroll: { params: { folder: string; path: string }; result: { path: string } };
  saveBrollAttribution: { params: { folder: string; format: 'csv' | 'md'; text: string }; result: { path: string } | null };
  importMedia: {
    params: { project: ProjectData; paths: string[]; mode: ImportMode };
    result: ImportResult;
  };
  /** Deletes the generated cache files of removed media from <project>/cache (never the media itself). */
  cleanupCache: { params: { items: CacheCleanupItem[] }; result: { removed: number } };
  writeRecovery: { params: { project: ProjectData }; result: { savedAt: number } };
  applyRecovery: { params: void; result: SaveResult };
  discardRecovery: { params: void; result: { discarded: boolean } };
  /** Writes a .srt under <folder>/captions/ (main/project/textFile.ts); `path` is absolute or folder-relative. */
  writeTextFile: {
    params: { folder: string; path: string; text: string };
    result: { path: string };
  };
}
export type ProjectMethodName = keyof ProjectMethods;

export const PROJECT_METHODS = [
  'create',
  'open',
  'save',
  'saveAs',
  'recent',
  'checkMedia',
  'relink',
  'pickMedia',
  'importLut',
  'pickFile',
  'importBroll',
  'saveBrollAttribution',
  'importMedia',
  'cleanupCache',
  'writeRecovery',
  'applyRecovery',
  'discardRecovery',
  'writeTextFile',
] as const satisfies readonly ProjectMethodName[];

export function isProjectMethod(value: unknown): value is ProjectMethodName {
  return typeof value === 'string' && (PROJECT_METHODS as readonly string[]).includes(value);
}

/** Exposed by the preload script as `window.mantegleProject` (kept apart from `window.mantegle`). */
export interface MantegleProjectApi {
  invoke<M extends ProjectMethodName>(
    method: M,
    params?: ProjectMethods[M]['params'],
  ): Promise<RpcOutcome<ProjectMethods[M]['result']>>;
  /** Absolute path of a dropped File (sandboxed renderers have no File.path); absent outside Electron. */
  pathForFile?(file: object): string;
}

/** File-menu commands: main (menu click) -> renderer, over IPC_CHANNELS.menuCommand. */
export const MENU_COMMANDS = ['newProject', 'openProject', 'openRecent', 'save', 'saveAs'] as const;
export type MenuCommandName = (typeof MENU_COMMANDS)[number];
export interface MenuCommand {
  command: MenuCommandName;
  /** Only for openRecent. Open / Save As / New open their dialogs in the main process. */
  path?: string;
}
export function isMenuCommand(value: unknown): value is MenuCommand {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { command?: unknown; path?: unknown };
  return (
    typeof v.command === 'string' &&
    (MENU_COMMANDS as readonly string[]).includes(v.command) &&
    (v.path === undefined || typeof v.path === 'string')
  );
}

/** The app menu's top-level entries, in bar order. The in-app bar asks for one of these by name, never by label. */
export const MENU_MENUS = ['file', 'edit', 'view', 'help'] as const;
export type MenuMenuName = (typeof MENU_MENUS)[number];

/** Open one top-level menu of the app menu at a point in the window (CSS pixels of the renderer). */
export interface MenuPopupRequest {
  menu: MenuMenuName;
  x: number;
  y: number;
}
export function isMenuPopupRequest(value: unknown): value is MenuPopupRequest {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { menu?: unknown; x?: unknown; y?: unknown };
  return (
    typeof v.menu === 'string' &&
    (MENU_MENUS as readonly string[]).includes(v.menu) &&
    typeof v.x === 'number' &&
    Number.isFinite(v.x) &&
    typeof v.y === 'number' &&
    Number.isFinite(v.y)
  );
}

/** Exposed by the preload script as `window.mantegleMenu`. */
export interface MantegleMenuApi {
  onCommand(listener: (command: MenuCommand) => void): () => void;
  /** Opens the app menu's File/Edit/View/Help submenu where the in-app bar was clicked; false when there is none. */
  popup(request: MenuPopupRequest): Promise<boolean>;
}

export interface ExportPreset {
  name: string;
  [key: string]: unknown;
}
export interface EncoderProbe {
  name: string;
  advertised: boolean;
  usable: boolean;
  reason: string | null;
}

/** Render queue (P22). Jobs live in the main process; the renderer only sees views (no job payload, no log). */
export type RenderJobState = 'pending' | 'running' | 'cancelling' | 'done' | 'failed' | 'cancelled';
export interface QueueEnqueueRequest {
  /** Project key = the project folder. */
  project: string;
  projectName: string;
  job: Obj;
  preset: string;
  encoder: string;
  bestQuality: boolean;
  outputDir: string;
  fileName: string;
  quickTest?: { start: number; end: number };
}
export interface QueueJob {
  id: string;
  project: string;
  title: string;
  state: RenderJobState;
  progress: number;
  eta: number | null;
  outputPath: string;
  preset: string;
  encoder: string;
  bestQuality: boolean;
  quickTest: boolean;
  error: { code: string; message: string } | null;
  warnings: string[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}
export interface QueueSnapshot {
  jobs: QueueJob[];
  paused: boolean;
}
export interface QueueMethods {
  /** Also restores the project's persisted jobs (once). */
  list: { params: { project: string }; result: QueueSnapshot };
  enqueue: { params: QueueEnqueueRequest; result: QueueJob };
  cancel: { params: { id: string }; result: boolean };
  retry: { params: { id: string }; result: QueueJob };
  resume: { params: void; result: boolean };
  /** Copyable diagnostic text. */
  log: { params: { id: string }; result: string };
  openFolder: { params: { id: string }; result: boolean };
  pickFolder: { params: void; result: string | null };
}
export type QueueMethodName = keyof QueueMethods;
export const QUEUE_METHODS = [
  'list',
  'enqueue',
  'cancel',
  'retry',
  'resume',
  'log',
  'openFolder',
  'pickFolder',
] as const satisfies readonly QueueMethodName[];
export function isQueueMethod(value: unknown): value is QueueMethodName {
  return typeof value === 'string' && (QUEUE_METHODS as readonly string[]).includes(value);
}

/** Exposed by the preload script as `window.mantegleQueue`. */
export interface MantegleQueueApi {
  invoke<M extends QueueMethodName>(
    method: M,
    params?: QueueMethods[M]['params'],
  ): Promise<RpcOutcome<QueueMethods[M]['result']>>;
  onChange(listener: (job: QueueJob) => void): () => void;
}

// eslint-disable-next-line no-control-regex
const BAD_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
/** null = valid, otherwise a short reason. Tokens: {project} {preset} {date}. */
export function validateFileTemplate(template: string): string | null {
  const t = template.trim();
  if (t === '' || t.length > 120) return 'length';
  const literal = t.replace(/\{(project|preset|date)\}/g, '');
  if (/[{}]/.test(literal)) return 'token';
  if (BAD_FILE_CHARS.test(literal)) return 'chars';
  if (/[. ]$/.test(literal) || t.includes('..')) return 'dots';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(t)) return 'reserved';
  return null;
}
/** File name (always .mp4); a quick test gets a _quicktest suffix so it can never replace the final file. */
export function expandFileTemplate(
  template: string,
  vars: { project: string; preset: string; date: string },
  quickTest = false,
): string {
  const clean = (v: string): string => v.replace(new RegExp(BAD_FILE_CHARS.source, 'g'), '_');
  const name = template
    .trim()
    .replace(/\{(project|preset|date)\}/g, (_m, k: 'project' | 'preset' | 'date') => clean(vars[k]))
    .replace(/\.mp4$/i, '');
  return `${name}${quickTest ? '_quicktest' : ''}.mp4`;
}

declare global {
  interface Window {
    mantegle?: MantegleApi;
    mantegleProject?: MantegleProjectApi;
    mantegleMenu?: MantegleMenuApi;
    mantegleQueue?: MantegleQueueApi;
    mantegleSettings?: MantegleSettingsApi;
  }
}
