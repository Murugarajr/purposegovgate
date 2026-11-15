import { sql } from 'kysely';
import { AuditWriteError, insertAudit } from '../audit/audit';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import { withGovernanceTx, type Trx } from '../db/tx';
import { buildResetExport, RESET_EXPORT_FORMAT, writeExportFile, type WrittenExport } from './export';
import { assertExportPath, ResetRefused, type ExportRoots } from './guards';
import { NotSeeded, readChecklist, type Blocker, type Checklist } from './quiescence';
// The operator's reset and maintenance commands as a library (task 27.2, design 8.2 to 8.6 as amended by S6). The command line in `cli.ts` only parses arguments and prints. Nothing here is
// reachable from any route: the route table has no reset or maintenance path (O-03), and the application database role cannot change `system_state` fields it does not hold.
//
// Every transition is ONE governance transaction (exclusive L1) that reads the state, checks the phase it moves from, changes the state and writes its audit event. If the audit event cannot
// be written the transition does not happen (R29.9). The phase is compare-and-swap by construction: the exclusive lock serializes the commands, and each one names the phases it may move from.

export type ResetPhase = 'STARTED' | 'QUIESCENT' | 'EXPORTED' | 'EXPORT_SKIPPED' | 'TORN_DOWN' | 'ABORTED';
export interface ResetContext {
  /** The operator-role connection. */
  db: Db;
  operatorId: string;
}
const MAINT = { profile: 'maintenance' } as const;
export const SKIP_EXPORT_PHRASE = 'SKIP EXPORT';
export const EXIT_MAINTENANCE_PHRASE = 'EXIT MAINTENANCE';
export const DEFAULT_DRAIN_TIMEOUT_MS = 90_000;
const requireOperator = (ctx: ResetContext) => {
  if (!ctx.operatorId) throw new ResetRefused('OPERATOR_ID_REQUIRED', 'PGG_OPERATOR_ID is required: every operator action is attributed to a named operator');
};

interface Row {
  environment_generation: string;
  mode: 'NORMAL' | 'MAINTENANCE';
  reset_phase: string | null;
  entered_by: string | null;
}
async function readState(trx: Trx): Promise<Row> {
  const s = await trx.selectFrom('system_state').select(['environment_generation', 'mode', 'reset_phase', 'entered_by']).executeTakeFirst();
  if (!s) throw new ResetRefused('NOT_SEEDED', 'the environment is not seeded');
  return s;
}
const setState = (trx: Trx, set: { mode?: 'NORMAL' | 'MAINTENANCE'; reset_phase?: ResetPhase | null; entered_by?: string | null }) =>
  trx.updateTable('system_state').set(set).execute();
const audit = (trx: Trx, ctx: ResetContext, action: string, generation: string, payload: Record<string, unknown>) =>
  insertAudit(trx, { actorId: ctx.operatorId, actorType: 'SYSTEM', action, resourceType: 'ENVIRONMENT', resourceId: generation, generation, payload: { ...payload, operator_id: ctx.operatorId, at_utc: new Date().toISOString() } });

/** Runs a governance transaction and turns an audit failure into a refusal that says nothing changed. */
async function transact<T>(ctx: ResetContext, fn: (trx: Trx) => Promise<T>): Promise<T> {
  requireOperator(ctx);
  try {
    return await withGovernanceTx(ctx.db, fn, MAINT);
  } catch (err) {
    if (err instanceof AuditWriteError) throw new ResetRefused('AUDIT_WRITE_FAILED', 'the audit event could not be written, so nothing was changed');
    if (err instanceof NotSeeded) throw new ResetRefused('NOT_SEEDED', 'the environment is not seeded');
    throw err;
  }
}

/** `reset start`: MAINTENANCE and the phase STARTED, with the audit event, in one transaction. */
export async function resetStart(ctx: ResetContext): Promise<{ generation: string }> {
  return transact(ctx, async (trx) => {
    const s = await readState(trx);
    if (s.mode === 'MAINTENANCE') {
      throw new ResetRefused('ALREADY_IN_MAINTENANCE', `the environment is already in MAINTENANCE (phase ${s.reset_phase ?? 'none'}, entered by ${s.entered_by ?? 'unknown'}). Use \`reset status\`, \`reset drain\`, \`reset abort\` or \`maintenance exit\``);
    }
    await audit(trx, ctx, 'ENVIRONMENT_RESET_STARTED', s.environment_generation, { phase: 'STARTED', previous_generation: s.environment_generation });
    await setState(trx, { mode: 'MAINTENANCE', reset_phase: 'STARTED', entered_by: ctx.operatorId });
    return { generation: s.environment_generation };
  });
}

/** Moves the phase from one of `from` to `to` and audits it. The mode stays as it is. */
async function movePhase(trx: Trx, ctx: ResetContext, spec: { from: ResetPhase[]; to: ResetPhase; action: string; payload?: Record<string, unknown> }): Promise<Row> {
  const s = await readState(trx);
  if (s.mode !== 'MAINTENANCE') throw new ResetRefused('NOT_IN_MAINTENANCE', 'the environment is in NORMAL mode; run `reset start` first');
  if (!s.reset_phase || !(spec.from as string[]).includes(s.reset_phase)) {
    throw new ResetRefused('WRONG_PHASE', `this step needs the reset phase to be ${spec.from.join(' or ')}; it is ${s.reset_phase ?? 'none'}`, { phase: s.reset_phase });
  }
  await audit(trx, ctx, spec.action, s.environment_generation, { ...spec.payload, from_phase: s.reset_phase, phase: spec.to });
  await setState(trx, { reset_phase: spec.to, entered_by: ctx.operatorId });
  return s;
}
const blockerPayload = (blockers: Blocker[]) => blockers.map((b) => ({ code: b.code, detail: b.detail }));

/** `reset abort`, and the abort every failure path takes (R29.16, R29.18, R29.23, R29.24). The System stays in MAINTENANCE. */
export async function resetAbort(ctx: ResetContext, reason: string, blockers: Blocker[] = []): Promise<{ fromPhase: string }> {
  return transact(ctx, async (trx) => {
    const s = await movePhase(trx, ctx, { from: ['STARTED', 'QUIESCENT', 'EXPORTED', 'EXPORT_SKIPPED'], to: 'ABORTED', action: 'ENVIRONMENT_RESET_ABORTED', payload: { reason, blockers: blockerPayload(blockers) } });
    return { fromPhase: s.reset_phase! };
  });
}

export interface DrainOptions {
  timeoutMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
  /** Test seam: replaces the wait between polls. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}
export type DrainResult =
  | { outcome: 'QUIESCENT'; checklist: Checklist }
  | { outcome: 'ABORTED'; reason: 'DRAIN_TIMEOUT' | 'OPERATOR_INTERRUPTED'; blockers: Blocker[] };
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

/**
 * `reset drain`: waits for Quiescence, polling under the exclusive governance lock so each reading is consistent. From STARTED, ABORTED (a new attempt in the same maintenance period) or QUIESCENT
 * (a re-verification). A timeout or a Ctrl-C aborts the reset, records the blockers, and leaves the System in MAINTENANCE.
 */
export async function resetDrain(ctx: ResetContext, opts: DrainOptions = {}): Promise<DrainResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? 1000;
  const sleep = opts.sleep ?? wait;
  const deadline = Date.now() + timeoutMs;
  let lastBlockers: Blocker[] = [];
  let attemptStarted = false;
  for (;;) {
    if (opts.signal?.aborted) {
      await abortIfStarted(ctx, 'OPERATOR_INTERRUPTED', lastBlockers);
      return { outcome: 'ABORTED', reason: 'OPERATOR_INTERRUPTED', blockers: lastBlockers };
    }
    try {
      const done = await transact(ctx, async (trx) => {
        const s = await readState(trx);
        if (s.mode !== 'MAINTENANCE') throw new ResetRefused('NOT_IN_MAINTENANCE', 'the environment is in NORMAL mode; run `reset start` first');
        if (s.reset_phase === 'ABORTED' && !attemptStarted) {
          await movePhase(trx, ctx, { from: ['ABORTED'], to: 'STARTED', action: 'ENVIRONMENT_RESET_DRAIN_RETRIED', payload: {} });
        } else if (!s.reset_phase || !['STARTED', 'QUIESCENT', 'ABORTED'].includes(s.reset_phase)) {
          throw new ResetRefused('WRONG_PHASE', `drain needs the reset phase to be STARTED, ABORTED or QUIESCENT; it is ${s.reset_phase ?? 'none'}`, { phase: s.reset_phase });
        }
        attemptStarted = true;
        const c = await readChecklist(trx);
        if (!c.quiescent) {
          lastBlockers = c.blockers;
          return null;
        }
        const cur = await readState(trx);
        if (cur.reset_phase !== 'QUIESCENT') {
          await movePhase(trx, ctx, { from: ['STARTED'], to: 'QUIESCENT', action: 'ENVIRONMENT_RESET_QUIESCENT', payload: { dispatched_requests: c.dispatched.length, outcome_unknown_requests: c.outcomeUnknown } });
        }
        return c;
      });
      if (done) return { outcome: 'QUIESCENT', checklist: done };
    } catch (err) {
      if (!(err instanceof ResetRefused) && classifyDbError(err).kind === 'LOCK_TIMEOUT') {
        lastBlockers = [{ code: 'GOVERNANCE_LOCK_BUSY', detail: 'the governance lock was held by another transaction for the whole wait' }];
      } else throw err;
    }
    if (Date.now() >= deadline) {
      await abortIfStarted(ctx, 'DRAIN_TIMEOUT', lastBlockers);
      return { outcome: 'ABORTED', reason: 'DRAIN_TIMEOUT', blockers: lastBlockers };
    }
    await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())), opts.signal);
  }
}
/** Aborts when a phase is in progress; an abort of a reset that is not in progress is not an error (Ctrl-C after nothing began). */
export async function abortIfStarted(ctx: ResetContext, reason: string, blockers: Blocker[] = []): Promise<boolean> {
  try {
    await resetAbort(ctx, reason, blockers);
    return true;
  } catch (err) {
    if (err instanceof ResetRefused && (err.code === 'WRONG_PHASE' || err.code === 'NOT_IN_MAINTENANCE')) return false;
    throw err;
  }
}

/** `reset skip-export`: the explicit, audited alternative to an export. Needs Quiescence, verified again here. */
export async function resetSkipExport(ctx: ResetContext, confirm: string | undefined): Promise<void> {
  if (confirm !== SKIP_EXPORT_PHRASE) throw new ResetRefused('CONFIRMATION_REQUIRED', `skipping the export needs --confirm "${SKIP_EXPORT_PHRASE}"`);
  const blocked = await transact(ctx, async (trx) => {
    const s = await readState(trx);
    if (s.mode === 'MAINTENANCE' && s.reset_phase === 'QUIESCENT') {
      const c = await readChecklist(trx);
      if (!c.quiescent) return c.blockers;
    }
    await movePhase(trx, ctx, { from: ['QUIESCENT'], to: 'EXPORT_SKIPPED', action: 'ENVIRONMENT_RESET_EXPORT_SKIPPED', payload: { export_taken: false } });
    return null;
  });
  if (blocked) {
    await abortIfStarted(ctx, 'QUIESCENCE_LOST', blocked);
    throw new ResetRefused('QUIESCENCE_LOST', 'Quiescence no longer holds; the reset was aborted. Run `reset drain` again', blocked);
  }
}

export interface StatusReport {
  checklist: Checklist;
  history: { seq: string; action: string; at: Date; actor: string }[];
}
/** `reset status` and `maintenance inspect`: the checklist and the reset-phase history since the last `reset start`. Read-only. */
export async function resetStatus(db: Db): Promise<StatusReport> {
  let checklist: Checklist;
  try {
    checklist = await readChecklist(db);
  } catch (err) {
    if (err instanceof NotSeeded) throw new ResetRefused('NOT_SEEDED', 'the environment is not seeded');
    throw err;
  }
  const history = (
    await sql<{ seq: string; action: string; ts: Date; actor_id: string }>`
      select seq::text, action, ts, actor_id from audit_events
      where (action like 'ENVIRONMENT_RESET_%' or action = 'MAINTENANCE_EXITED')
        and seq >= coalesce((select max(seq) from audit_events where action = 'ENVIRONMENT_RESET_STARTED'), 0)
      order by seq`.execute(db)
  ).rows.map((r) => ({ seq: r.seq, action: r.action, at: r.ts, actor: r.actor_id }));
  return { checklist, history };
}

export interface InspectReport extends StatusReport {
  /** Requests whose outcome nobody recorded (DISPATCHED) and requests whose outcome is unknown. Identifiers and timestamps only. */
  unrecordedOutcomes: { requestId: string; status: string; createdAt: Date }[];
  pendingRelease: { requestId: string; createdAt: Date }[];
  recentAudit: { seq: string; action: string; at: Date; actor: string; resourceType: string }[];
}
/** `maintenance inspect` (R29.19): blocking requests, leases, heartbeats, unknown outcomes, outputs awaiting release, the phase history and the last audit events. Read-only. */
export async function maintenanceInspect(db: Db): Promise<InspectReport> {
  const base = await resetStatus(db);
  const unrecorded = (await sql<{ id: string; status: string; created_at: Date }>`
    select id, status, created_at from action_requests where status in ('DISPATCHED', 'OUTCOME_UNKNOWN') order by created_at desc limit 50`.execute(db)).rows;
  const pending = (await sql<{ id: string; created_at: Date }>`select id, created_at from action_requests where status = 'RESULT_RECORDED' order by created_at desc limit 50`.execute(db)).rows;
  const recent = (await sql<{ seq: string; action: string; ts: Date; actor_id: string; resource_type: string }>`
    select seq::text, action, ts, actor_id, resource_type from audit_events order by seq desc limit 10`.execute(db)).rows;
  return {
    ...base,
    unrecordedOutcomes: unrecorded.map((r) => ({ requestId: r.id, status: r.status, createdAt: r.created_at })),
    pendingRelease: pending.map((r) => ({ requestId: r.id, createdAt: r.created_at })),
    recentAudit: recent.map((r) => ({ seq: r.seq, action: r.action, at: r.ts, actor: r.actor_id, resourceType: r.resource_type })),
  };
}

/**
 * `maintenance exit`: back to NORMAL, with its audit event, in one transaction. Nothing restarts, replays or is released (R29.21): AUTHORIZED requests wait for an explicit execute, RESULT_RECORDED
 * outputs wait for an explicit release with its recheck, and an overdue DISPATCHED request is resolved by the sweeper, never redispatched.
 */
export async function maintenanceExit(ctx: ResetContext, confirm: string | undefined): Promise<{ fromPhase: string | null }> {
  if (confirm !== EXIT_MAINTENANCE_PHRASE) throw new ResetRefused('CONFIRMATION_REQUIRED', `leaving maintenance needs --confirm "${EXIT_MAINTENANCE_PHRASE}"`);
  return transact(ctx, async (trx) => {
    const s = await readState(trx);
    if (s.mode !== 'MAINTENANCE') throw new ResetRefused('NOT_IN_MAINTENANCE', 'the environment is not in MAINTENANCE');
    await audit(trx, ctx, 'MAINTENANCE_EXITED', s.environment_generation, { from_phase: s.reset_phase, entered_by: s.entered_by });
    await setState(trx, { mode: 'NORMAL', reset_phase: null, entered_by: ctx.operatorId });
    return { fromPhase: s.reset_phase };
  });
}

export interface ExportOptions {
  out: string;
  roots: ExportRoots;
  signal?: AbortSignal;
}
export interface ExportResult {
  path: string;
  sha256: string;
  bytes: number;
  requests: number;
  auditEvents: number;
}
/**
 * `reset export`: the redacted summary (`reset-export/1`) to a path outside the repository and the web root. A refused PATH changes nothing (the operator picks another). Once the path is accepted,
 * any failure aborts the reset (R29.23): the operator then runs `reset drain` again, and either exports again or skips explicitly.
 */
export async function resetExport(ctx: ResetContext, opts: ExportOptions): Promise<ExportResult> {
  requireOperator(ctx);
  const target = assertExportPath(opts.out, opts.roots);
  const built = await transact(ctx, async (trx) => {
    const s = await readState(trx);
    if (s.mode !== 'MAINTENANCE') throw new ResetRefused('NOT_IN_MAINTENANCE', 'the environment is in NORMAL mode; run `reset start` first');
    if (s.reset_phase !== 'QUIESCENT' && s.reset_phase !== 'EXPORTED') {
      throw new ResetRefused('WRONG_PHASE', `export needs the reset phase to be QUIESCENT (run \`reset drain\`); it is ${s.reset_phase ?? 'none'}`, { phase: s.reset_phase });
    }
    return buildResetExport(trx, { operatorId: ctx.operatorId, now: new Date() });
  }).catch(async (err) => {
    if (err instanceof ResetRefused || err instanceof NotSeeded) throw err;
    await abortIfStarted(ctx, 'EXPORT_FAILED');
    throw new ResetRefused('EXPORT_FAILED', 'the export could not be built; the reset was aborted. Run `reset drain` again, then export again or skip explicitly');
  });
  if (!built.checklist.quiescent) {
    await abortIfStarted(ctx, 'QUIESCENCE_LOST', built.checklist.blockers);
    throw new ResetRefused('QUIESCENCE_LOST', 'Quiescence no longer holds; the reset was aborted. Run `reset drain` again', built.checklist.blockers);
  }
  if (opts.signal?.aborted) {
    await abortIfStarted(ctx, 'OPERATOR_INTERRUPTED');
    throw new ResetRefused('OPERATOR_INTERRUPTED', 'interrupted before anything was written; the reset was aborted');
  }
  let written: WrittenExport;
  try {
    written = writeExportFile(target, `${JSON.stringify(built.document, null, 2)}\n`);
  } catch (err) {
    await abortIfStarted(ctx, 'EXPORT_FAILED');
    throw err instanceof ResetRefused ? new ResetRefused(err.code, `${err.message}. The reset was aborted; run \`reset drain\` again, then export again or skip explicitly`) : err;
  }
  try {
    const blocked = await transact(ctx, async (trx) => {
      const c = await readChecklist(trx);
      if (!c.quiescent) return c.blockers;
      await movePhase(trx, ctx, {
        from: ['QUIESCENT', 'EXPORTED'], to: 'EXPORTED', action: 'ENVIRONMENT_RESET_EXPORTED',
        payload: { export_taken: true, format: RESET_EXPORT_FORMAT, sha256: written.sha256, bytes: written.bytes, requests: built.requestCount, audit_events: built.auditEventCount },
      });
      return null;
    });
    if (blocked) {
      written.discard();
      await abortIfStarted(ctx, 'QUIESCENCE_LOST', blocked);
      throw new ResetRefused('QUIESCENCE_LOST', 'Quiescence no longer holds; the export was removed and the reset was aborted', blocked);
    }
  } catch (err) {
    if (!(err instanceof ResetRefused && err.code === 'QUIESCENCE_LOST')) {
      written.discard();
      await abortIfStarted(ctx, 'EXPORT_FAILED').catch(() => false);
    }
    throw err;
  }
  return { path: target, sha256: written.sha256, bytes: written.bytes, requests: built.requestCount, auditEvents: built.auditEventCount };
}
