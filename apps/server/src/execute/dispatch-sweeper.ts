import { admission } from '@pgg/core';
import { uuidv7 } from '@pgg/core';
import { sql } from 'kysely';
import { insertAudit } from '../audit/audit';
import type { Db } from '../db/pool';
import { classifyDbError } from '../db/errors';
import { withExecutionTx } from '../db/tx';
import { serverNow, type Clock } from '../time';
// The dispatch sweeper (task 18.1, design 6.2). It marks a request that stayed DISPATCHED longer than model_timeout + 15 s as OUTCOME_UNKNOWN.
// It NEVER calls a provider and NEVER redispatches: this module has no import path to the model adapter (lint rule), and a crash after the
// reservation may have meant nothing was sent, yet the request is still treated as possibly dispatched (R32.8).
export interface DispatchSweepDeps {
  db: Db;
  /** The configured model timeout in milliseconds. */
  modelTimeoutMs: number;
  /** The grace added to the timeout before a DISPATCHED request is declared unknown. */
  graceMs?: number;
  clock?: Clock;
}
export interface DispatchSweepResult {
  marked: number;
  claimed: number;
  skippedBusy: boolean;
}
export const DISPATCH_SWEEP_BATCH = 50;
export const DISPATCH_GRACE_MS = 15_000;
/**
 * One sweep: shared L1, then a bounded batch claimed with SKIP LOCKED (a request whose result is being recorded right now is skipped and picked
 * up later). Eligibility is rechecked from the locked rows and every write is conditional, so a result that won the race is never overwritten.
 */
export async function sweepDispatchOnce(deps: DispatchSweepDeps, limit = DISPATCH_SWEEP_BATCH): Promise<DispatchSweepResult> {
  try {
    return await withExecutionTx(deps.db, 'sweep', async (trx) => {
      const sys = await trx.selectFrom('system_state').select('mode').executeTakeFirst();
      if (!sys || !admission(sys.mode, 'DISPATCH_SWEEP').admitted) return { marked: 0, claimed: 0, skippedBusy: false }; // admitted in MAINTENANCE until Quiescence (R29.22)
      const now = await serverNow(trx, deps.clock);
      const cutoff = new Date(now.getTime() - deps.modelTimeoutMs - (deps.graceMs ?? DISPATCH_GRACE_MS));
      const due = (
        await sql<{ id: string; correlation_id: string; environment_generation: string; attempt: string }>`
          select r.id, r.correlation_id, r.environment_generation,
                 (select attempt_id::text from execution_attempts a where a.request_id = r.id and a.kind = 'HOSTED' and a.outcome = 'DISPATCHED') as attempt
          from action_requests r
          where r.status = 'DISPATCHED' and r.dispatched_at <= ${cutoff}
          order by r.id limit ${limit} for update of r skip locked`.execute(trx)
      ).rows;
      let marked = 0;
      for (const r of due) {
        if (!r.attempt) continue; // no durable dispatch attempt: nothing to attach an outcome to, so it is left alone
        const have = await trx.selectFrom('execution_attempts').select('attempt_id').where('dispatch_attempt_id', '=', r.attempt).executeTakeFirst();
        if (have) continue;
        const u = await trx.updateTable('action_requests').set({ status: 'OUTCOME_UNKNOWN', previous_status: 'DISPATCHED', primary_reason_code: null }).where('id', '=', r.id).where('status', '=', 'DISPATCHED').executeTakeFirst();
        if (Number(u.numUpdatedRows) !== 1) continue;
        await trx.insertInto('execution_attempts').values({ attempt_id: uuidv7(), request_id: r.id, kind: 'HOSTED', outcome: 'UNKNOWN', dispatch_attempt_id: r.attempt, created_at: now }).execute();
        await trx.updateTable('dispatch_leases').set({ released_at: now }).where('request_id', '=', r.id).execute();
        await insertAudit(trx, {
          requestId: r.id, correlationId: r.correlation_id, generation: r.environment_generation, actorId: 'dispatch-sweeper', actorType: 'SYSTEM',
          action: 'HOSTED_OUTCOME_UNKNOWN', resourceType: 'ACTION_REQUEST', resourceId: r.id,
          payload: { operation: 'DRAFT_REPLY', outcome_class: 'UNKNOWN', cause: 'NO_RESULT_RECORDED_WITHIN_TIMEOUT', dispatch_attempt_id: r.attempt, redispatched: false },
        });
        marked += 1;
      }
      return { marked, claimed: due.length, skippedBusy: false };
    });
  } catch (err) {
    if (classifyDbError(err).kind === 'LOCK_TIMEOUT') return { marked: 0, claimed: 0, skippedBusy: true }; // behind a governance mutation; the next sweep tries again
    throw err;
  }
}
