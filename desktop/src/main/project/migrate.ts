// Engine job-schema migration through the sidecar's migrate_job RPC (docs/RPC.md). Plugs into ProjectService as `migrateJob`.
import type { JobMigrator } from './service';

type Obj = Record<string, unknown>;

/** The slice of SidecarManager used here (structural, so tests can fake it). */
export interface MigrateTransport {
  readonly status: string;
  request(method: string, params?: object): Promise<unknown>;
}

/** Request failures that only mean "the engine is not reachable right now". */
const UNAVAILABLE = new Set(['NOT_READY', 'SIDECAR_EXITED']);

/** null (sidecar missing / not ready / gone) lets ProjectService keep its JOB_MIGRATION_PENDING warning. */
export function sidecarMigrator(get: () => MigrateTransport | null): JobMigrator {
  return async (job) => {
    const mgr = get();
    if (mgr === null || mgr.status !== 'ready') return null;
    let reply: unknown;
    try {
      reply = await mgr.request('migrate_job', { job });
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && UNAVAILABLE.has(code)) return null;
      throw e;
    }
    const out = (reply as { job?: unknown } | null)?.job;
    if (typeof out !== 'object' || out === null || Array.isArray(out)) {
      throw new Error('migrate_job returned no job object');
    }
    return out as Obj;
  };
}
