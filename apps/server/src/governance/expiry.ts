import type { Selectable } from 'kysely';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import type { Database } from '../db/types';

export type RequestRow = Selectable<Database['action_requests']>;
export type TaskRow = Selectable<Database['approval_tasks']>;
export type ApprovalRow = Selectable<Database['approvals']>;

export const OPEN_STATUSES = ['AWAITING_APPROVAL', 'AUTHORIZED', 'BLOCKED_PENDING_REVIEW'] as const;

/**
 * Persists EXPIRED for one locked, non-terminal pre-execution request whose pending task or unconsumed approval has reached its
 * `expires_at` (R31.13). Eligibility is rechecked from the rows the caller already locked, and every update is conditional on the row
 * still being PENDING or APPROVED, so a request that was decided, closed or already expired in the meantime is skipped and no event is
 * written twice. `expires_at` is never written. Returns whether anything was expired.
 *
 * It is deliberately limited to AWAITING_APPROVAL, AUTHORIZED and BLOCKED_PENDING_REVIEW: DISPATCHED and RESULT_RECORDED hosted-model
 * states are not touched here (S4 defines their expiry).
 */
export async function expireIfDue(trx: Trx, r: RequestRow, t: TaskRow | undefined, a: ApprovalRow | undefined, now: Date, actorId = 'system'): Promise<boolean> {
  if (!(OPEN_STATUSES as readonly string[]).includes(r.status)) return false;
  const taskDue = !!t && t.status === 'PENDING' && new Date(t.expires_at).getTime() <= now.getTime();
  const apprDue = !!a && a.status === 'APPROVED' && new Date(a.expires_at).getTime() <= now.getTime();
  if (!taskDue && !apprDue) return false;
  const common = { requestId: r.id, correlationId: r.correlation_id, generation: r.environment_generation, actorId, actorType: 'SYSTEM' as const, reasonCode: 'APPROVAL_EXPIRED' };
  let did = false;
  if (taskDue) {
    const u = await trx.updateTable('approval_tasks').set({ status: 'EXPIRED' }).where('id', '=', t!.id).where('status', '=', 'PENDING').executeTakeFirst();
    if (Number(u.numUpdatedRows) === 1) {
      did = true;
      await insertAudit(trx, { ...common, action: 'APPROVAL_TASK_EXPIRED', resourceType: 'APPROVAL_TASK', resourceId: t!.id });
    }
  }
  if (apprDue) {
    const u = await trx.updateTable('approvals').set({ status: 'EXPIRED' }).where('id', '=', a!.id).where('status', '=', 'APPROVED').executeTakeFirst();
    if (Number(u.numUpdatedRows) === 1) {
      did = true;
      await insertAudit(trx, { ...common, action: 'APPROVAL_EXPIRED', resourceType: 'APPROVAL', resourceId: a!.id });
    }
  }
  if (!did) return false;
  const u = await trx
    .updateTable('action_requests')
    .set({ status: 'EXPIRED', previous_status: r.status, primary_reason_code: 'APPROVAL_EXPIRED' })
    .where('id', '=', r.id)
    .where('status', '=', r.status)
    .executeTakeFirst();
  if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked'); // cannot happen under the row lock; fail closed
  await insertAudit(trx, { ...common, action: 'ACTION_REQUEST_EXPIRED', resourceType: 'ACTION_REQUEST', resourceId: r.id, decision: 'DENY' });
  return true;
}
