// The diagnostic bundle (P53): logs, versions and the settings, with every path and secret taken out before the text exists.
//
// The bundle is written to disk and handed to a person (or attached to a bug report), so the sanitiser is a whitelist as far as
// it can be: it keeps versions and flags, and it replaces anything that looks like a path, a user name or a credential.

/** What the sanitiser is told about this machine, so it can take the real names out rather than guess at them. */
export interface SanitiseContext {
  home: string;
  appData: string;
  /** Project folders that were open recently. */
  projectPaths?: string[];
  /** The OS user name, when it is known. */
  userName?: string;
}

const SECRET_KEY = /(token|secret|password|passwd|api[-_]?key|credential|cookie|auth)/i;
const WINDOWS_PATH = /[A-Za-z]:\\[^\s"',;]*/g;
const UNIX_PATH = /\/(?:home|Users|root|var|tmp|mnt|opt|private)\/[^\s"',;]*/g;

/** A value that may be a secret: keep a fingerprint, never the value. */
export function redact(value: unknown): string {
  const text = typeof value === 'string' ? value : String(value);
  if (!text) return '';
  return `<redacted ${text.length} chars>`;
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One string of text with the known folders, any remaining path and the user name taken out. */
export function sanitiseText(text: string, context: SanitiseContext): string {
  let out = text;
  const known = [context.home, context.appData, ...(context.projectPaths ?? [])]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .sort((a, b) => b.length - a.length); // the longest first: a project inside the home folder must not be half-replaced
  for (const value of known) {
    out = out.replace(new RegExp(escapeForRegExp(value), 'gi'), value === context.home ? '<home>' : '<path>');
  }
  out = out.replace(WINDOWS_PATH, '<path>').replace(UNIX_PATH, '<path>');
  if (context.userName && context.userName.length > 2) {
    out = out.replace(new RegExp(`\\b${escapeForRegExp(context.userName)}\\b`, 'gi'), '<user>');
  }
  return out;
}

/** Settings as they may appear in a bundle: paths and secrets replaced, everything else kept (it is what makes a report useful). */
export function sanitiseSettings(settings: Record<string, unknown>, context: SanitiseContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (SECRET_KEY.test(key)) {
      out[key] = redact(value);
      continue;
    }
    if (typeof value === 'string' && (key.toLowerCase().endsWith('dir') || key.toLowerCase().endsWith('path'))) {
      out[key] = value ? sanitiseText(value, context) : '';
      continue;
    }
    if (typeof value === 'string') {
      out[key] = sanitiseText(value, context);
      continue;
    }
    out[key] = value;
  }
  return out;
}

export interface DiagnosticInput {
  app: { name: string; version: string; electron: string; chrome: string; node: string; platform: string; arch: string };
  engine?: Record<string, unknown>;
  settings: Record<string, unknown>;
  logs: string;
  context: SanitiseContext;
}

/** The bundle as text: a header a person can read, then the settings, then the logs. */
export function buildDiagnosticBundle(input: DiagnosticInput): string {
  const lines: string[] = [];
  lines.push(`# ${input.app.name} diagnostics`);
  lines.push(`version: ${input.app.version}`);
  lines.push(`electron: ${input.app.electron}`);
  lines.push(`chrome: ${input.app.chrome}`);
  lines.push(`node: ${input.app.node}`);
  lines.push(`platform: ${input.app.platform} ${input.app.arch}`);
  if (input.engine) {
    for (const [key, value] of Object.entries(input.engine)) lines.push(`engine.${key}: ${String(value)}`);
  }
  lines.push('');
  lines.push('## settings');
  lines.push(JSON.stringify(sanitiseSettings(input.settings, input.context), null, 2));
  lines.push('');
  lines.push('## logs');
  lines.push(sanitiseText(input.logs, input.context));
  return `${lines.join('\n')}\n`;
}
