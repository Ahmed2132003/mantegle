import { describe, expect, it } from 'vitest';
import { appendCrash, crashFromError, crashLogPath, formatCrash } from './crash';

const context = { home: 'C:\\Users\\ahmed', appData: 'C:\\Users\\ahmed\\AppData', userName: 'ahmed' };

describe('crash records', () => {
  it('writes a block with the kind, the message and a readable time', () => {
    const text = formatCrash({ kind: 'renderer-gone', message: 'gone', at: Date.UTC(2026, 11, 14, 19, 0, 0) }, context);
    expect(text).toContain('2026-12-14T19:00:00.000Z');
    expect(text).toContain('renderer-gone: gone');
  });

  it('takes the paths and the user name out of the stack', () => {
    const text = formatCrash(
      {
        kind: 'uncaught-exception',
        message: 'boom',
        stack: 'Error: boom\n    at open (C:\\Users\\ahmed\\AppData\\app\\main.js:10:3)\n    at ahmed',
      },
      context,
    );
    expect(text).not.toContain('ahmed');
    expect(text).toContain('<path>');
  });

  it('keeps the detail the caller passes', () => {
    const text = formatCrash({ kind: 'child-gone', message: 'gone', detail: { reason: 'crashed', exitCode: 5 } }, context);
    expect(text).toContain('"reason":"crashed"');
    expect(text).toContain('"exitCode":5');
  });

  it('reads a thrown error without trusting its shape', () => {
    expect(crashFromError('uncaught-exception', new Error('nope'))).toMatchObject({ kind: 'uncaught-exception', message: 'nope' });
    expect(crashFromError('unhandled-rejection', 'a string')).toEqual({ kind: 'unhandled-rejection', message: 'a string' });
    expect(crashFromError('unhandled-rejection', { a: 1 }).message).toBe('{"a":1}');
  });

  it('appends, and keeps the newest part when the log would grow past the cap', () => {
    expect(appendCrash('', 'first\n')).toBe('first\n');
    expect(appendCrash('first\n', 'second\n')).toBe('first\nsecond\n');
    const long = `${'x'.repeat(200)}\n`;
    const kept = appendCrash(long.repeat(10), 'newest\n', 500);
    expect(Buffer.byteLength(kept, 'utf8')).toBeLessThanOrEqual(500);
    expect(kept).toContain('newest');
  });

  it('puts the log in the app data folder', () => {
    expect(crashLogPath('/data/mantegle')).toBe('/data/mantegle/crash.log');
    expect(crashLogPath('C:\\Users\\ahmed\\AppData\\Roaming\\Mantegle').endsWith('Mantegle/crash.log')).toBe(true);
  });
});
