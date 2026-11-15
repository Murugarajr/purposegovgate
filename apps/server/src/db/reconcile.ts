import { sql } from 'kysely';
import type { Db } from './pool';

/** Pause before the single bounded re-check (design 3.6: about one second). Tests shorten it through the deps. */
export const DEFAULT_RECHECK_MS = 1000;

export type CommitOutcome = 'COMMITTED' | 'UNCONFIRMED';

/**
 * Uncertain-commit reconciliation (R31.8, design 3.6). After a connection failure the server cannot tell whether COMMIT
 * happened, and a missing attempt row right after the failure is NOT proof of rollback: the COMMIT may still be in flight.
 * So it looks the attempt up, waits once for a bounded time, looks again, and otherwise reports UNCONFIRMED. It never reports
 * COMMITTED without finding the durable attempt row, and it never starts another attempt itself.
 *
 * `probe` runs a single read on a pooled connection that is not the failed one (a failed pg client is discarded by the pool).
 * A probe that itself fails counts as "not found yet", never as "rolled back".
 */
export async function confirmCommit(probe: () => Promise<boolean>, opts: { recheckMs?: number } = {}): Promise<CommitOutcome> {
  const safe = () => probe().catch(() => false);
  if (await safe()) return 'COMMITTED';
  await new Promise((r) => setTimeout(r, opts.recheckMs ?? DEFAULT_RECHECK_MS));
  return (await safe()) ? 'COMMITTED' : 'UNCONFIRMED';
}

export const intakeAttemptCommitted = (db: Db, attemptId: string) => async (): Promise<boolean> =>
  (await sql<{ n: number }>`select 1 as n from action_requests where intake_attempt_id = ${attemptId}`.execute(db)).rows.length > 0;

/** True when the durable invocation start of this attempt exists (T_start, S5 repair of D3). */
export const usageStartRecorded = (db: Db, attemptId: string) => async (): Promise<boolean> =>
  (await sql<{ n: number }>`select 1 as n from usage_starts where start_id = ${attemptId}`.execute(db)).rows.length > 0;

export const commitAttemptCommitted = (db: Db, attemptId: string) => async (): Promise<boolean> =>
  (await sql<{ n: number }>`select 1 as n from execution_attempts where attempt_id = ${attemptId} and outcome in ('COMMITTED', 'DISPATCHED')`.execute(db)).rows.length > 0;
