import { admission } from '@pgg/core';
import { sql } from 'kysely';
import type { Db } from '../db/pool';
import { classifyDbError } from '../db/errors';
import { withExecutionTx } from '../db/tx';
import { serverNow, type Clock } from '../time';
import { OPEN_STATUSES, expireIfDue, type ApprovalRow, type RequestRow, type TaskRow } from './expiry';

export interface SweepDeps {
  db: Db;
  /** Test seam (server time). Absent in production. */
  clock?: Clock;
}
export interface SweepResult {
  /** Requests persisted as EXPIRED by this call. */
  expired: number;
  /** Rows this call locked. Rows another transaction held were skipped and are picked up by a later call. */
  claimed: number;
  /** True when governance (or another long transaction) held L1, so this call did nothing. The next call tries again. */
  skippedBusy: boolean;
}
export const SWEEP_BATCH = 50;
const openList = sql.raw(OPEN_STATUSES.map((s) => `'${s}'`).join(','));

/**
 * One sweep (T_sweep, design 3.5): shared L1, then a bounded batch of due requests claimed with `FOR UPDATE SKIP LOCKED` in ascending ID
 * order, so a row another transaction holds is skipped, never waited for. Eligibility is rechecked from the locked rows, and every write is
 * conditional (`expireIfDue`), so a request decided, closed, expired or finished in the meantime is left alone and no event is duplicated.
 * It only records an expiry that server time has already reached: it never writes or extends `expires_at`. It never touches DISPATCHED or
 * RESULT_RECORDED requests, EXECUTED requests, or any terminal one. If a governance mutation holds L1 it gives up quietly (`skippedBusy`);
 * a failed audit write throws and the whole batch rolls back.
 */
export async function sweepOnce(deps: SweepDeps, limit = SWEEP_BATCH): Promise<SweepResult> {
  try {
    return await withExecutionTx(deps.db, 'sweep', async (trx) => {
      const sys = await trx.selectFrom('system_state').select('mode').executeTakeFirst();
      if (!sys || !admission(sys.mode, 'EXPIRY_SWEEP').admitted) return { expired: 0, claimed: 0, skippedBusy: false }; // kept stopped in MAINTENANCE: expiry changes governed state
      const now = await serverNow(trx, deps.clock);
      const due = (
        await sql<RequestRow>`
          select r.* from action_requests r
          where r.status in (${openList})
            and (exists (select 1 from approval_tasks t where t.request_id = r.id and t.status = 'PENDING' and t.expires_at <= ${now})
              or exists (select 1 from approvals a where a.request_id = r.id and a.status = 'APPROVED' and a.expires_at <= ${now}))
          order by r.id
          limit ${limit}
          for update of r skip locked`.execute(trx)
      ).rows;
      if (!due.length) return { expired: 0, claimed: 0, skippedBusy: false };
      const ids = due.map((r) => r.id);
      const tasks = new Map((await sql<TaskRow>`select * from approval_tasks where request_id = any(${ids}::uuid[]) order by id for update`.execute(trx)).rows.map((t) => [t.request_id, t]));
      const approvals = new Map((await sql<ApprovalRow>`select * from approvals where request_id = any(${ids}::uuid[]) order by id for update`.execute(trx)).rows.map((a) => [a.request_id, a]));
      let expired = 0;
      for (const r of due) if (await expireIfDue(trx, r, tasks.get(r.id), approvals.get(r.id), now)) expired += 1;
      return { expired, claimed: due.length, skippedBusy: false };
    });
  } catch (err) {
    const f = classifyDbError(err);
    // A lock timeout here is the shared-L1 wait behind a governance mutation. Nothing was changed; the next sweep tries again.
    if (f.kind === 'LOCK_TIMEOUT') return { expired: 0, claimed: 0, skippedBusy: true };
    throw err;
  }
}

export interface SweeperHandle {
  /** Stops scheduling, waits for a sweep that is already running to finish (its transaction commits or rolls back whole), then resolves. Safe to call twice. */
  stop: () => Promise<void>;
}
/**
 * Runs `step` every `intervalMs`, never overlapping with itself. An error is reported to `onError` and the schedule continues. The result is
 * awaited BEFORE the optional callback is looked at, so the work never depends on a callback being supplied (the S3 bootstrap bug). Several
 * server instances may run it at once: SKIP LOCKED and the conditional writes make that safe.
 */
export function startPeriodic<R>(
  step: () => Promise<R>,
  opts: {
    intervalMs: number;
    onError?: (err: unknown) => void;
    onResult?: (r: R) => void;
    /** When it returns false (the heartbeat is fenced), this tick runs nothing and the next one is scheduled as usual. Absent means always run. */
    shouldRun?: () => boolean;
  },
): SweeperHandle {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> = Promise.resolve();
  const tick = () => {
    if (stopped) return;
    running = (async () => {
      if (opts.shouldRun && !opts.shouldRun()) return;
      try {
        const result = await step();
        opts.onResult?.(result);
      } catch (err) {
        opts.onError?.(err);
      }
    })().finally(() => {
      if (!stopped) timer = setTimeout(tick, opts.intervalMs);
    });
  };
  timer = setTimeout(tick, opts.intervalMs);
  return {
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await running;
    },
  };
}
/** The expiry sweeper (every 15 s in production). */
export function startSweeper(
  deps: SweepDeps,
  opts: { intervalMs: number; onError?: (err: unknown) => void; onSweep?: (r: SweepResult) => void; shouldRun?: () => boolean },
): SweeperHandle {
  return startPeriodic(() => sweepOnce(deps), { intervalMs: opts.intervalMs, onError: opts.onError, onResult: opts.onSweep, shouldRun: opts.shouldRun });
}
