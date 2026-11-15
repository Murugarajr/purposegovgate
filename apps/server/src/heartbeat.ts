import { sql } from 'kysely';
import { currentMode } from './admission';
import type { Db } from './db/pool';
import { startPeriodic, type SweeperHandle } from './governance/sweeper';
// Process heartbeats (task 27.1, design 8.3 condition 4, S6 amendments 3 and 4). ONLY the server writes one; the agent holds no database access and writes none. A heartbeat is how the
// operator's `reset drain` sees that the server is stopped. It is not a governance table, so no governance lock is taken; the only write privilege the application role has on it is
// to add its own row, move that row's heartbeat time and remove it on a clean stop.
export const HEARTBEAT_INTERVAL_MS = 5_000;
/** A heartbeat older than this is a stopped process (four missed beats). */
export const HEARTBEAT_TTL_MS = 20_000;
/** Serializes two servers starting at the same moment. A session-independent advisory key, distinct from the governance lock. */
const STARTUP_LOCK_KEY = 5202;
export class AnotherServerRunning extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super(`another server process has a live heartbeat for this database; a second live server is not supported (design 8.7). If it was stopped moments ago, try again in about ${retryAfterSeconds} seconds`);
    this.name = 'AnotherServerRunning';
  }
}
/**
 * Refuses to start a second live server, unless the environment is in MAINTENANCE (design 8.7), then records this process's heartbeat. The check and the insert run in one transaction under
 * an advisory lock, so two simultaneous starts cannot both pass. Rows older than the TTL belong to stopped processes and are removed.
 */
export async function claimServerSlot(db: Db, instanceId: string, opts: { ttlMs?: number } = {}): Promise<void> {
  const ttlSeconds = (opts.ttlMs ?? HEARTBEAT_TTL_MS) / 1000;
  await db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${STARTUP_LOCK_KEY})`.execute(trx);
    await sql`delete from process_heartbeats where heartbeat_at < now() - make_interval(secs => ${ttlSeconds})`.execute(trx);
    const live = Number((await sql<{ n: string }>`select count(*) n from process_heartbeats where process = 'server' and instance_id <> ${instanceId}`.execute(trx)).rows[0]!.n);
    if (live > 0 && (await currentMode(trx)) !== 'MAINTENANCE') throw new AnotherServerRunning(Math.ceil(ttlSeconds));
    await sql`insert into process_heartbeats (process, instance_id) values ('server', ${instanceId}) on conflict (process, instance_id) do update set heartbeat_at = now()`.execute(trx);
  });
}
export async function beat(db: Db, instanceId: string): Promise<void> {
  await sql`insert into process_heartbeats (process, instance_id) values ('server', ${instanceId}) on conflict (process, instance_id) do update set heartbeat_at = now()`.execute(db);
}
export interface HeartbeatHandle extends SweeperHandle {
  /** Stops writing and removes this process's own row, so a clean restart is not refused. */
  stop(): Promise<void>;
}
export function startHeartbeat(db: Db, instanceId: string, opts: { intervalMs?: number; onError?: (err: unknown) => void } = {}): HeartbeatHandle {
  const timer = startPeriodic(() => beat(db, instanceId), { intervalMs: opts.intervalMs ?? HEARTBEAT_INTERVAL_MS, onError: opts.onError });
  return {
    async stop() {
      await timer.stop();
      await sql`delete from process_heartbeats where process = 'server' and instance_id = ${instanceId}`.execute(db).catch(() => undefined);
    },
  };
}
/** Server processes with a heartbeat newer than the TTL, for `reset status` and the tests. */
export async function liveServers(q: Db, ttlMs = HEARTBEAT_TTL_MS): Promise<{ instance_id: string; heartbeat_at: Date; started_at: Date }[]> {
  return (await sql<{ instance_id: string; heartbeat_at: Date; started_at: Date }>`
    select instance_id, heartbeat_at, started_at from process_heartbeats where process = 'server' and heartbeat_at >= now() - make_interval(secs => ${ttlMs / 1000}) order by started_at`.execute(q)).rows;
}
