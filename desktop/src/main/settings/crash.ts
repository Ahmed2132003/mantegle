// Crash records (P53): a crash is written down where it can be read later, with the same sanitiser the diagnostic bundle uses.
//
// Nothing here restarts the app or swallows the crash: the record is written, then the app does what it would have done.
import { join } from 'node:path';
import { sanitiseText } from './sanitise';
import type { SanitiseContext } from './sanitise';

export type CrashKind = 'uncaught-exception' | 'unhandled-rejection' | 'renderer-gone' | 'child-gone';

export interface CrashRecord {
  kind: CrashKind;
  message: string;
  stack?: string;
  /** Anything the caller knows: a reason, an exit code, the process type. */
  detail?: Record<string, unknown>;
  at?: number;
}

export const CRASH_FILE = 'crash.log';
/** The log is a record, not a diary: past this it is trimmed to the most recent entries. */
export const CRASH_MAX_BYTES = 512 * 1024;

export function crashLogPath(userData: string): string {
  // Forward slashes on every platform: the path is written into records people paste, and Windows accepts them for file work.
  return join(userData, CRASH_FILE).replaceAll('\\', '/');
}

/** One block a person can read and paste, with paths and the user name taken out. */
export function formatCrash(record: CrashRecord, context: SanitiseContext): string {
  const at = new Date(record.at ?? Date.now()).toISOString();
  const lines = [`[${at}] ${record.kind}: ${record.message}`];
  if (record.detail && Object.keys(record.detail).length) {
    lines.push(`  detail: ${JSON.stringify(record.detail)}`);
  }
  if (record.stack) {
    lines.push(
      ...record.stack
        .split('\n')
        .slice(0, 12)
        .map((line) => `  ${line.trim()}`),
    );
  }
  return `${sanitiseText(lines.join('\n'), context)}\n`;
}

/** Append to the log, keeping the newest part when it would grow past the cap. Never throws. */
export function appendCrash(existing: string, block: string, maxBytes = CRASH_MAX_BYTES): string {
  const next = `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}${block}`;
  if (Buffer.byteLength(next, 'utf8') <= maxBytes) return next;
  // Keep the tail: the newest crash is the interesting one.
  const tail = next.slice(Math.max(0, next.length - Math.floor(maxBytes / 2)));
  const firstBreak = tail.indexOf('\n[');
  return firstBreak > 0 ? tail.slice(firstBreak + 1) : tail;
}

/** Turn a Node error (or anything thrown) into a record without trusting its shape. */
export function crashFromError(kind: CrashKind, error: unknown): CrashRecord {
  if (error instanceof Error) {
    return { kind, message: error.message || error.name, stack: error.stack };
  }
  return { kind, message: typeof error === 'string' ? error : JSON.stringify(error) };
}
