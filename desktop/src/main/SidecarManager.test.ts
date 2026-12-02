// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { IPC_CHANNELS, PROTOCOL_VERSION, RPC_METHODS } from '../shared/ipc';
import type { SidecarEvent } from '../shared/ipc';
import { createRpcClient } from './rpc';
import { NdjsonFramer, SidecarManager } from './SidecarManager';
import type { SidecarError, SidecarOptions } from './SidecarManager';

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));

const MOCK = fileURLToPath(new URL('./__mocks__/mock-sidecar.py', import.meta.url));
const PY = ['python3', 'python'].find((c) => spawnSync(c, ['--version']).status === 0) ?? 'python';

const made: SidecarManager[] = [];
function make(mode = '', o: Partial<SidecarOptions> = {}): SidecarManager {
  const m = new SidecarManager({
    pythonPath: PY,
    args: [MOCK],
    env: { ...process.env, MOCK_MODE: mode },
    requestTimeoutMs: 2000,
    handshakeTimeoutMs: 3000,
    stopGraceMs: 1000,
    backoffBaseMs: 20,
    backoffMaxMs: 80,
    maxRestarts: 3,
    ...o,
  });
  made.push(m);
  return m;
}
afterEach(async () => {
  await Promise.all(made.splice(0).map((m) => m.stop()));
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for condition');
    await sleep(10);
  }
}
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: unknown) => (e as SidecarError).code,
  );
// Windows pipes deliver python's stderr with CRLF; the framer splits on '\n' only,
// so log lines keep a trailing '\r' and exact-match assertions below would miss them.
const logText = (m: SidecarManager) =>
  m.getLogs().map((l) => (l.message.endsWith('\r') ? l.message.slice(0, -1) : l.message));

test('ndjson_partial_framing_reconstructs_message', () => {
  const f = new NdjsonFramer();
  expect(f.push('{"a":')).toEqual([]);
  expect(f.push('1}\n{"b"')).toEqual(['{"a":1}']);
  expect(f.push(':2}\n')).toEqual(['{"b":2}']);
  const bytes = Buffer.from('مرحبا\n');
  expect([...f.push(bytes.subarray(0, 3)), ...f.push(bytes.subarray(3))]).toEqual(['مرحبا']);
});

test('ndjson_multi_message_chunk_dispatches_both', () => {
  const f = new NdjsonFramer();
  expect(f.push('{"a":1}\n{"b":2}\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
  expect(f.flush()).toEqual(['{"c"']);
});

test('hello_success_enables_rpc_and_captures_stderr', async () => {
  const m = make();
  await expect(m.request('echo')).rejects.toMatchObject({ code: 'NOT_READY' });
  const hello = await m.start();
  expect(hello.protocol_version).toBe(PROTOCOL_VERSION);
  expect(m.status).toBe('ready');
  expect(await m.request('echo', { x: 'é' })).toEqual({ x: 'é' });
  const client = createRpcClient(m);
  expect((await client.hello()).protocol_version).toBe(1);
  expect(Object.keys(client).sort()).toEqual([...RPC_METHODS].sort());
  await until(() => logText(m).includes('mock stderr ready'));
});

test('hello_mismatch_fails_startup_without_restart', async () => {
  const m = make('badversion');
  expect(await code(m.start())).toBe('PROTOCOL_MISMATCH');
  await until(() => m.status === 'failed' && m.pid === null);
  await sleep(100);
  expect(m.status).toBe('failed');
});

test('exit_before_handshake_rejects_and_keeps_stderr', async () => {
  const m = make('exit_early');
  expect(await code(m.start())).toBe('SIDECAR_EXITED');
  expect(m.status).toBe('failed');
  expect(logText(m)).toContain('mock stderr ready');
});

test('missing_executable_rejects_spawn_failed', async () => {
  const m = make('', { pythonPath: '/nonexistent/mantegle-python' });
  expect(await code(m.start())).toBe('SPAWN_FAILED');
  expect(m.status).toBe('failed');
  expect(m.pid).toBeNull();
});

test('request_correlation_concurrent_responses', async () => {
  const m = make();
  await m.start();
  const r = await Promise.all([
    m.request('sleep', { ms: 200 }),
    m.request('sleep', { ms: 20 }),
    m.request('echo', { k: 1 }),
  ]);
  expect(r).toEqual([{ slept: 200 }, { slept: 20 }, { k: 1 }]);
  expect(m.pendingCount).toBe(0);
});

test('request_timeout_rejects_and_error_responses_map', async () => {
  const m = make();
  await m.start();
  const t0 = Date.now();
  await expect(m.request('never', {}, 150)).rejects.toMatchObject({ code: 'TIMEOUT' });
  expect(Date.now() - t0).toBeLessThan(1500);
  expect(m.pendingCount).toBe(0);
  await expect(m.request('fail')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  await expect(m.request('nope')).rejects.toMatchObject({ code: 'METHOD_NOT_FOUND' });
});

test('crash_rejects_outstanding_then_restarts', async () => {
  const m = make();
  await m.start();
  const pid1 = m.pid;
  const never = code(m.request('never', {}, 5000));
  const crash = code(m.request('crash'));
  expect(await Promise.all([never, crash])).toEqual(['SIDECAR_EXITED', 'SIDECAR_EXITED']);
  expect(m.pendingCount).toBe(0);
  await until(() => m.status === 'ready' && m.pid !== pid1);
  expect(await m.request('pid')).toEqual({ pid: m.pid });
});

test('restart_backoff_is_bounded', async () => {
  const m = make('die_after_hello', { maxRestarts: 2 });
  await m.start();
  await until(() => m.status === 'failed');
  const text = logText(m).join('\n');
  expect(text).toContain('restart #1 in 20 ms');
  expect(text).toContain('restart #2 in 40 ms');
  expect(text).toContain('giving up');
  expect(m.pid).toBeNull();
});

test('event_routing_only_subscribed_listeners_receive_matching_events', async () => {
  const m = make();
  await m.start();
  const a: SidecarEvent[] = [];
  const b: SidecarEvent[] = [];
  const c: SidecarEvent[] = [];
  m.onEvent((e) => a.push(e), { events: ['progress'] });
  m.onEvent((e) => b.push(e), { jobId: 'j2' });
  const offC = m.onEvent((e) => c.push(e));
  await m.request('emit_event', { jobId: 'j1' });
  await until(() => c.length === 2);
  expect(a.map((e) => e.event)).toEqual(['progress']);
  expect(b).toEqual([]);
  offC();
  await m.request('emit_event', { jobId: 'j1' });
  await until(() => a.length === 2);
  await sleep(50);
  expect(c).toHaveLength(2);
});

test('framing_over_real_process_split_multi_invalid_and_duplicate', async () => {
  const m = make();
  await m.start();
  expect(await m.request('split')).toEqual({ text: 'مرحبا' });
  const events: SidecarEvent[] = [];
  m.onEvent((e) => events.push(e));
  expect(await m.request('multi')).toEqual({ multi: true });
  expect(events.map((e) => e.event)).toEqual(['log']);
  expect(await m.request('garbage')).toEqual({ after: 'garbage' });
  expect(await m.request('echo', { ok: 1 })).toEqual({ ok: 1 });
  expect(await m.request('dup')).toEqual({ n: 1 });
  await until(() => logText(m).some((l) => l.includes('unknown or late response id 99999')));
  expect(logText(m).some((l) => l.includes('invalid JSON line ignored'))).toBe(true);
  expect(m.pendingCount).toBe(0);
});

test('shutdown_terminates_child_and_cancels_restart', async () => {
  const m = make();
  await m.start();
  await m.stop();
  expect(m.status).toBe('stopped');
  expect(m.pid).toBeNull();
  const slow = make('', { backoffBaseMs: 400 });
  await slow.start();
  void slow.request('crash').catch(() => undefined);
  await until(() => slow.status === 'restarting');
  await slow.stop();
  await sleep(600);
  expect(slow.status).toBe('stopped');
  expect(slow.pid).toBeNull();
});

test('start_is_idempotent_and_never_duplicates_the_child', async () => {
  const m = make();
  const [h1, h2] = await Promise.all([m.start(), m.start()]);
  expect(h1).toBe(h2);
  const pid = m.pid;
  await m.start();
  expect(m.pid).toBe(pid);
});

test('preload_exposes_narrow_typed_api_without_node_access', async () => {
  const { contextBridge, ipcRenderer } = await import('electron');
  await import('../preload/index');
  const call = vi.mocked(contextBridge.exposeInMainWorld).mock.calls[0];
  expect(call?.[0]).toBe('mantegle');
  const api = call?.[1] as Record<string, unknown>;
  expect(Object.keys(api).sort()).toEqual(['getLogs', 'onEvent', 'onLog', 'platform', 'rpc']);
  expect(Object.keys(api['rpc'] as object)).toEqual(['invoke']);
  for (const k of ['require', 'process', 'child_process', 'fs', 'ipcRenderer']) {
    expect(k in api).toBe(false);
  }
  await (api['rpc'] as { invoke: (m: string) => Promise<unknown> }).invoke('hello');
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_CHANNELS.rpcInvoke, 'hello', undefined);
});
