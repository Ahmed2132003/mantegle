// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { sidecarMigrator } from './migrate';
import type { MigrateTransport } from './migrate';

const job = { schema_version: 0, template_id: 3 };
const transport =
  (status: string, request: MigrateTransport['request']): (() => MigrateTransport) =>
  () => ({ status, request });

test('migrates_through_the_sidecar_migrate_job_rpc', async () => {
  const request = vi.fn(async () => ({
    job: { schema_version: 1, template_id: 4 },
    from_version: 0,
    to_version: 1,
    migrated: true,
  }));
  const out = await sidecarMigrator(transport('ready', request))(job);
  expect(out).toEqual({ schema_version: 1, template_id: 4 });
  expect(request).toHaveBeenCalledWith('migrate_job', { job });
});

test('no_sidecar_or_not_ready_returns_null_without_calling_it', async () => {
  const request = vi.fn();
  expect(await sidecarMigrator(() => null)(job)).toBeNull();
  expect(await sidecarMigrator(transport('starting', request))(job)).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

test('sidecar_unavailable_errors_return_null_but_real_errors_propagate', async () => {
  const gone = Object.assign(new Error('gone'), { code: 'SIDECAR_EXITED' });
  expect(
    await sidecarMigrator(transport('ready', async () => Promise.reject(gone)))(job),
  ).toBeNull();
  const bad = Object.assign(new Error('bad'), { code: 'INVALID_ARGUMENT' });
  await expect(
    sidecarMigrator(transport('ready', async () => Promise.reject(bad)))(job),
  ).rejects.toThrow('bad');
});

test('a_reply_without_a_job_object_is_an_error', async () => {
  await expect(
    sidecarMigrator(transport('ready', async () => ({ migrated: true })))(job),
  ).rejects.toThrow('no job object');
});
