import { sql } from 'kysely';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';
import { HEARTBEAT_TTL_MS, liveServers } from '../heartbeat';
// Quiescence (task 27.2, design 8.3 as amended by S6 items 3 and 4). It is the one definition used by `reset status`, `reset drain`, `reset export`, `reset skip-export`, `reset teardown` and
// `maintenance inspect`. It reads only what the operator role may read, and never Material Parameters, digests, model output or credentials.
//
// The environment is quiescent when ALL of these hold:
//   1. mode is MAINTENANCE (so nothing new begins; the governance lock held exclusively means no Execution Commit Point is open);
//   2. no server process has a heartbeat newer than the TTL (the operator stopped the server; the agent holds no database access and writes none);
//   3. no dispatch lease is active, where active means `released_at IS NULL` (no lease TTL and no lease refresh).
// A DISPATCHED request that has no active lease, and every OUTCOME_UNKNOWN request, are reported but do not block: the System uses no provider webhook or callback, so once the server is stopped
// nothing can record or release their result here. A persisted OUTCOME_UNKNOWN is not proof that the provider stopped working (R29.25).

export type BlockerCode = 'NOT_IN_MAINTENANCE' | 'LIVE_SERVER_HEARTBEAT' | 'ACTIVE_DISPATCH_LEASE' | 'GOVERNANCE_LOCK_BUSY';
export interface Blocker {
  code: BlockerCode;
  detail: string;
}
export interface Checklist {
  generation: string;
  mode: 'NORMAL' | 'MAINTENANCE';
  phase: string | null;
  enteredBy: string | null;
  quiescent: boolean;
  blockers: Blocker[];
  liveServers: { instanceId: string; heartbeatAgeSeconds: number }[];
  activeLeases: { requestId: string; ownerProcess: string; leaseAgeSeconds: number }[];
  /** DISPATCHED requests, with whether a lease is still active. A DISPATCHED request without one has an outcome nobody recorded. */
  dispatched: { requestId: string; dispatchedAt: Date | null; hasActiveLease: boolean }[];
  outcomeUnknown: number;
  resultRecordedPendingRelease: number;
}

export class NotSeeded extends Error {
  constructor() {
    super('the environment is not seeded');
    this.name = 'NotSeeded';
  }
}

/** Reads the checklist inside the caller's transaction or on a plain connection. For a decision, call it inside a governance transaction so the answer cannot change under the caller. */
export async function readChecklist(q: Db | Trx, opts: { ttlMs?: number } = {}): Promise<Checklist> {
  const s = await (q as Db).selectFrom('system_state').select(['environment_generation', 'mode', 'reset_phase', 'entered_by']).executeTakeFirst();
  if (!s) throw new NotSeeded();
  const ttl = opts.ttlMs ?? HEARTBEAT_TTL_MS;
  const servers = await liveServers(q as Db, ttl);
  const nowRow = (await sql<{ now: Date }>`select now() as now`.execute(q)).rows[0]!;
  const leases = (await sql<{ request_id: string; owner_process: string; age: number }>`
    select request_id, owner_process, extract(epoch from (now() - heartbeat_at))::float8 as age from dispatch_leases where released_at is null order by heartbeat_at`.execute(q)).rows;
  const dispatched = (await sql<{ id: string; dispatched_at: Date | null; leased: boolean }>`
    select r.id, r.dispatched_at, exists (select 1 from dispatch_leases l where l.request_id = r.id and l.released_at is null) as leased
    from action_requests r where r.status = 'DISPATCHED' order by r.dispatched_at nulls last, r.id`.execute(q)).rows;
  const unknown = Number((await sql<{ n: string }>`select count(*) n from action_requests where status = 'OUTCOME_UNKNOWN'`.execute(q)).rows[0]!.n);
  const pending = Number((await sql<{ n: string }>`select count(*) n from action_requests where status = 'RESULT_RECORDED'`.execute(q)).rows[0]!.n);
  const blockers: Blocker[] = [];
  if (s.mode !== 'MAINTENANCE') blockers.push({ code: 'NOT_IN_MAINTENANCE', detail: 'the environment is in NORMAL mode; run `reset start` first' });
  for (const sv of servers) {
    blockers.push({ code: 'LIVE_SERVER_HEARTBEAT', detail: `server ${sv.instance_id} wrote a heartbeat ${Math.max(0, Math.round((nowRow.now.getTime() - sv.heartbeat_at.getTime()) / 1000))}s ago; stop it and wait up to ${Math.ceil(ttl / 1000)}s` });
  }
  for (const l of leases) {
    blockers.push({ code: 'ACTIVE_DISPATCH_LEASE', detail: `request ${l.request_id} holds an unreleased dispatch lease (${l.owner_process}); start the server in MAINTENANCE so its dispatch sweeper records the outcome, then stop it` });
  }
  return {
    generation: s.environment_generation,
    mode: s.mode,
    phase: s.reset_phase,
    enteredBy: s.entered_by,
    quiescent: blockers.length === 0,
    blockers,
    liveServers: servers.map((sv) => ({ instanceId: sv.instance_id, heartbeatAgeSeconds: Math.max(0, Math.round((nowRow.now.getTime() - sv.heartbeat_at.getTime()) / 1000)) })),
    activeLeases: leases.map((l) => ({ requestId: l.request_id, ownerProcess: l.owner_process, leaseAgeSeconds: Math.round(l.age) })),
    dispatched: dispatched.map((d) => ({ requestId: d.id, dispatchedAt: d.dispatched_at, hasActiveLease: d.leased })),
    outcomeUnknown: unknown,
    resultRecordedPendingRelease: pending,
  };
}

/** The checklist as plain lines for the terminal. No identifiers beyond request and process IDs. */
export function formatChecklist(c: Checklist): string[] {
  const lines = [
    `environment generation: ${c.generation}`,
    `mode: ${c.mode}${c.phase ? `   reset phase: ${c.phase}` : ''}${c.enteredBy ? `   entered by: ${c.enteredBy}` : ''}`,
    `quiescent: ${c.quiescent ? 'YES' : 'NO'}`,
    `  mode is MAINTENANCE:               ${c.mode === 'MAINTENANCE' ? 'ok' : 'NOT MET'}`,
    `  no live server heartbeat:          ${c.liveServers.length === 0 ? 'ok' : `NOT MET (${c.liveServers.length})`}`,
    `  no active dispatch lease:          ${c.activeLeases.length === 0 ? 'ok' : `NOT MET (${c.activeLeases.length})`}`,
    `informational: ${c.dispatched.length} DISPATCHED request(s), ${c.outcomeUnknown} OUTCOME_UNKNOWN, ${c.resultRecordedPendingRelease} RESULT_RECORDED awaiting release`,
  ];
  for (const b of c.blockers) lines.push(`blocker ${b.code}: ${b.detail}`);
  return lines;
}
