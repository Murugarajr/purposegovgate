import { sql, type RawBuilder } from 'kysely';
import type { ReasonCode } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import { serverNow, type Clock } from '../time';
import { OPEN_STATUSES, expireIfDue, type ApprovalRow, type RequestRow, type TaskRow } from './expiry';

export type InvalidationReason = 'SUSPENSION' | 'LIFECYCLE' | 'OWNER_CHANGE' | 'APPLICABLE_POLICY_CHANGE' | 'REVIEWER';
export interface CloseSpec {
  code: ReasonCode;
  invalidation: InvalidationReason;
  /** What caused it, stored in the audit payload (ids and short labels only). */
  cause: Record<string, unknown>;
}
export interface CloseResult {
  /** Requests set to DENIED, ascending ID order. */
  denied: string[];
  /** Requests whose period had already ended, which were recorded as EXPIRED instead (the expiry came first). */
  expired: string[];
}

const openList = sql.raw(OPEN_STATUSES.map((s) => `'${s}'`).join(','));

/** Where-clauses for the requests a mutation can affect. */
export const scopeOf = {
  /**
   * Every OPEN request submitted through one integration, hosted or local (S4 amendment D3). Open means AWAITING_APPROVAL, AUTHORIZED or
   * BLOCKED_PENDING_REVIEW, so a hosted request that has not reached its Dispatch Reservation is closed like any other, while DISPATCHED,
   * RESULT_RECORDED and completed requests are never in the open set and are left untouched (their output is controlled at release).
   */
  integration: (integrationId: string): RawBuilder<unknown> => sql`r.integration_id = ${integrationId}`,
  agent: (agentId: string): RawBuilder<unknown> => sql`r.agent_id = ${agentId}`,
  useCase: (useCaseId: string): RawBuilder<unknown> => sql`r.agent_id in (select id from agents where use_case_id = ${useCaseId})`,
  category: (useCaseId: string, operation: string): RawBuilder<unknown> =>
    sql`r.operation = ${operation} and r.agent_id in (select id from agents where use_case_id = ${useCaseId})`,
  /** Requests whose pending task, or unconsumed approval, needs this owner role for this use case (R12.22). */
  ownerRole: (useCaseId: string, role: string): RawBuilder<unknown> =>
    sql`exists (select 1 from approval_tasks t where t.request_id = r.id and t.use_case_id = ${useCaseId} and t.required_role = ${role})`,
  ids: (ids: string[]): RawBuilder<unknown> => sql`r.id = any(${ids}::uuid[])`,
} as const;

/**
 * Locks the open requests in scope in ASCENDING ID order (O3), then their tasks and approvals in ascending ID order (O4), and reads
 * everything AFTER the exclusive governance lock was granted. The caller must already hold exclusive L1.
 */
export async function lockOpenRequests(trx: Trx, scope: RawBuilder<unknown>): Promise<{ requests: RequestRow[]; tasks: Map<string, TaskRow>; approvals: Map<string, ApprovalRow> }> {
  const requests = (
    await sql<RequestRow>`select r.* from action_requests r where r.status in (${openList}) and ${scope} order by r.id for update of r`.execute(trx)
  ).rows;
  const ids = requests.map((r) => r.id);
  const tasks = new Map<string, TaskRow>();
  const approvals = new Map<string, ApprovalRow>();
  if (ids.length) {
    for (const t of (await sql<TaskRow>`select * from approval_tasks where request_id = any(${ids}::uuid[]) order by id for update`.execute(trx)).rows) tasks.set(t.request_id, t);
    for (const a of (await sql<ApprovalRow>`select * from approvals where request_id = any(${ids}::uuid[]) order by id for update`.execute(trx)).rows) approvals.set(a.request_id, a);
  }
  return { requests, tasks, approvals };
}

/**
 * Invalidates the task and approval of each locked request and sets it to DENIED with `spec.code`, one audit event per object, all in
 * the caller's transaction (R27.13, R27.14, R27.17, R12.22, R12.16). A request whose task or approval had ALREADY reached its expiry
 * time is recorded as EXPIRED instead: the period ended first. Requests that reached a commit point or a Dispatch Reservation are not in
 * the open set, so they are never altered (R27.16).
 */
export async function closeLocked(
  trx: Trx,
  locked: Awaited<ReturnType<typeof lockOpenRequests>>,
  spec: CloseSpec,
  actor: Actor,
  clock?: Clock,
): Promise<CloseResult> {
  const now = await serverNow(trx, clock);
  const out: CloseResult = { denied: [], expired: [] };
  for (const r of locked.requests) {
    const t = locked.tasks.get(r.id);
    const a = locked.approvals.get(r.id);
    if (await expireIfDue(trx, r, t, a, now)) {
      out.expired.push(r.id);
      continue;
    }
    const common = { requestId: r.id, correlationId: r.correlation_id, generation: r.environment_generation, actorId: actor.id, actorType: 'USER' as const, reasonCode: spec.code };
    const payload = { invalidation_reason: spec.invalidation, ...spec.cause };
    if (t && t.status === 'PENDING') {
      await trx.updateTable('approval_tasks').set({ status: 'INVALIDATED', invalidation_reason: spec.invalidation }).where('id', '=', t.id).where('status', '=', 'PENDING').execute();
      await insertAudit(trx, { ...common, action: 'APPROVAL_TASK_INVALIDATED', resourceType: 'APPROVAL_TASK', resourceId: t.id, payload });
    }
    if (a && a.status === 'APPROVED') {
      await trx.updateTable('approvals').set({ status: 'INVALIDATED', invalidation_reason: spec.invalidation }).where('id', '=', a.id).where('status', '=', 'APPROVED').execute();
      await insertAudit(trx, { ...common, action: 'APPROVAL_INVALIDATED', resourceType: 'APPROVAL', resourceId: a.id, payload });
    }
    const u = await trx
      .updateTable('action_requests')
      .set({ status: 'DENIED', previous_status: r.status, primary_reason_code: spec.code })
      .where('id', '=', r.id)
      .where('status', '=', r.status)
      .executeTakeFirst();
    if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked'); // cannot happen under the row lock; fail closed
    await insertAudit(trx, { ...common, action: 'ACTION_REQUEST_DENIED_BY_GOVERNANCE', resourceType: 'ACTION_REQUEST', resourceId: r.id, decision: 'DENY', payload });
    out.denied.push(r.id);
  }
  return out;
}

/** Convenience: lock the requests in scope and close them. Requires exclusive L1 already held by the caller. */
export async function closeInScope(trx: Trx, scope: RawBuilder<unknown>, spec: CloseSpec, actor: Actor, clock?: Clock): Promise<CloseResult> {
  return closeLocked(trx, await lockOpenRequests(trx, scope), spec, actor, clock);
}
