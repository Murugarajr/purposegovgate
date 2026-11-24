import { sql } from 'kysely';
import { currentMode } from './admission';
import type { Db } from './db/pool';
import type { SweeperHandle } from './governance/sweeper';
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
/** After a failed beat, one retry this soon (not a full interval). */
export const HEARTBEAT_FAST_RETRY_MS = 1_000;
/**
 * Fenced after this long without a successful beat, measured from the START of the last successful write, so the database's
 * own heartbeat age is at most this and the server fences before the TTL whatever the clock offset. Above the worst age after
 * one transient failure (about 13 s), so a single missed beat never fences; below the 20 s TTL, so it fences before a second
 * server could pass the startup claim.
 */
export const HEARTBEAT_FENCE_MS = 15_000;
const FENCE_WATCHDOG_MS = 1_000;
/** Exit code when this server finds its slot taken by another server's claim. */
export const EXIT_SLOT_LOST = 3;
export type HeartbeatState = 'normal' | 'degraded' | 'fenced' | 'slot_lost';
/** Numbers and states only: never an identifier, address, credential or query. */
export interface HeartbeatStateChange {
  from: HeartbeatState;
  to: HeartbeatState;
  consecutiveFailures: number;
  msSinceLastSuccess: number;
}
/**
 * Renews this process's own row. Update only: it never inserts, so a row removed by another server's startup claim (it was stale)
 * is never written back. Returns false when the row no longer exists, which means the slot was lost.
 */
export async function beat(db: Db, instanceId: string): Promise<boolean> {
  const r = await sql`update process_heartbeats set heartbeat_at = now() where process = 'server' and instance_id = ${instanceId}`.execute(db);
  return Number(r.numAffectedRows ?? 0) === 1;
}
/**
 * Whether this server may resume after being fenced: no OTHER server row is younger than the TTL, unless the environment is in
 * MAINTENANCE, exactly the exception the startup claim makes (design 8.6, 8.7).
 */
export async function slotStillOwned(db: Db, instanceId: string, opts: { ttlMs?: number } = {}): Promise<boolean> {
  const ttlSeconds = (opts.ttlMs ?? HEARTBEAT_TTL_MS) / 1000;
  const others = Number(
    (await sql<{ n: string }>`select count(*) n from process_heartbeats where process = 'server' and instance_id <> ${instanceId} and heartbeat_at >= now() - make_interval(secs => ${ttlSeconds})`.execute(db))
      .rows[0]!.n,
  );
  return others === 0 || (await currentMode(db)) === 'MAINTENANCE';
}
export interface HeartbeatHandle extends SweeperHandle {
  /** Stops writing and removes this process's own row, so a clean restart is not refused. It never touches another server's row. */
  stop(): Promise<void>;
  state(): HeartbeatState;
  /** True while fenced or after the slot was lost: new background-job runs pause and state-changing requests are refused. */
  isFenced(): boolean;
}
export interface HeartbeatOptions {
  intervalMs?: number;
  fastRetryMs?: number;
  fenceMs?: number;
  /** Monotonic time (ms) at the start of the successful startup claim. Defaults to now. */
  lastSuccessAt?: number;
  /** Monotonic clock in ms. Defaults to `performance.now`. */
  now?: () => number;
  /** Test seam for one renewal. Defaults to `beat`. */
  beatOnce?: () => Promise<boolean>;
  /** Test seam for the recovery ownership check. Defaults to `slotStillOwned`. */
  checkOwnership?: () => Promise<boolean>;
  onError?: (err: unknown) => void;
  onStateChange?: (change: HeartbeatStateChange) => void;
  /** Called once when the slot is lost. The caller shuts down cleanly and exits with EXIT_SLOT_LOST. */
  onSlotLost?: () => void;
}
/**
 * The heartbeat writer (design 8.7). Every `intervalMs` it renews this server's row. After a failure it retries once after
 * `fastRetryMs`. If no beat has succeeded for `fenceMs` it is fenced (reversible); the first success after that resumes only if
 * the slot is still owned. A renewal that finds no row means another server claimed the slot: it stops and reports it once.
 */
export function startHeartbeat(db: Db, instanceId: string, opts: HeartbeatOptions = {}): HeartbeatHandle {
  const intervalMs = opts.intervalMs ?? HEARTBEAT_INTERVAL_MS;
  const fastRetryMs = opts.fastRetryMs ?? HEARTBEAT_FAST_RETRY_MS;
  const fenceMs = opts.fenceMs ?? HEARTBEAT_FENCE_MS;
  const now = opts.now ?? (() => performance.now());
  const beatOnce = opts.beatOnce ?? (() => beat(db, instanceId));
  const checkOwnership = opts.checkOwnership ?? (() => slotStillOwned(db, instanceId));
  let state: HeartbeatState = 'normal';
  let consecutiveFailures = 0;
  let lastSuccessStart = opts.lastSuccessAt ?? now();
  let stopped = false;
  let nextIsFastRetry = false;
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> = Promise.resolve();

  const transition = (to: HeartbeatState) => {
    if (state === to) return;
    const from = state;
    state = to;
    opts.onStateChange?.({ from, to, consecutiveFailures, msSinceLastSuccess: Math.max(0, Math.round(now() - lastSuccessStart)) });
  };
  const checkFence = () => {
    if ((state === 'normal' || state === 'degraded') && now() - lastSuccessStart >= fenceMs) transition('fenced');
  };
  const watchdog = setInterval(checkFence, FENCE_WATCHDOG_MS);
  watchdog.unref?.();
  const schedule = (ms: number) => {
    if (!stopped && state !== 'slot_lost') timer = setTimeout(attempt, ms);
  };
  const loseSlot = () => {
    if (state === 'slot_lost') return;
    transition('slot_lost');
    clearInterval(watchdog);
    opts.onSlotLost?.();
  };
  const failed = (err: unknown, wasFastRetry: boolean) => {
    consecutiveFailures += 1;
    opts.onError?.(err);
    if (state === 'normal') transition('degraded');
    checkFence();
    nextIsFastRetry = !wasFastRetry;
    schedule(wasFastRetry ? intervalMs : fastRetryMs);
  };
  function attempt() {
    timer = null;
    if (stopped || state === 'slot_lost') return;
    const wasFastRetry = nextIsFastRetry;
    nextIsFastRetry = false;
    const started = now();
    running = (async () => {
      let renewed: boolean;
      try {
        renewed = await beatOnce();
      } catch (err) {
        failed(err, wasFastRetry);
        return;
      }
      if (!renewed) return loseSlot(); // the row is gone: never written back
      if (state === 'fenced') {
        let owned: boolean;
        try {
          owned = await checkOwnership();
        } catch (err) {
          failed(err, wasFastRetry);
          return;
        }
        if (!owned) return loseSlot();
      }
      lastSuccessStart = started;
      if (state !== 'normal') transition('normal');
      consecutiveFailures = 0;
      schedule(intervalMs);
    })();
  }
  schedule(intervalMs);

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      clearInterval(watchdog);
      await running;
      await sql`delete from process_heartbeats where process = 'server' and instance_id = ${instanceId}`.execute(db).catch(() => undefined);
    },
    state: () => state,
    isFenced: () => state === 'fenced' || state === 'slot_lost',
  };
}
/** Server processes with a heartbeat newer than the TTL, for `reset status` and the tests. */
export async function liveServers(q: Db, ttlMs = HEARTBEAT_TTL_MS): Promise<{ instance_id: string; heartbeat_at: Date; started_at: Date }[]> {
  return (await sql<{ instance_id: string; heartbeat_at: Date; started_at: Date }>`
    select instance_id, heartbeat_at, started_at from process_heartbeats where process = 'server' and heartbeat_at >= now() - make_interval(secs => ${ttlMs / 1000}) order by started_at`.execute(q)).rows;
}
