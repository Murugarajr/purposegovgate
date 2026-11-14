import {
  combineApplicability,
  permissionApplicability,
  ruleApplicability,
  type Applicability,
  type PermissionVersion,
  type RuleVersion,
} from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { isCurrentOwner } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import { serverNow } from '../time';
import { closeLocked } from './closure';
import { GovernanceError, hasRole, runGovernance, type GovDeps, type GovResult } from './common';
import { outstandingCauses, recordApplicabilityDecision, type ApplicabilityFinding, type BlockCause } from './decisions';
import { expireIfDue, type ApprovalRow, type RequestRow, type TaskRow } from './expiry';

/**
 * Who may re-evaluate or invalidate a BLOCKED_PENDING_REVIEW request: an authorized Reviewer, an Administrator, or the assigned Security
 * Owner of its use case (R30.9). There is NO control that releases a blocked request, here or anywhere (R30.9).
 */
async function authorizeReview(trx: Trx, who: Actor, requestId: string, useCaseId: string): Promise<void> {
  if (hasRole(who, 'Administrator') || hasRole(who, 'Reviewer')) return;
  if (hasRole(who, 'Security Owner') && (await isCurrentOwner(trx, { useCaseId, role: 'SECURITY_OWNER', accountId: who.id }))) return;
  throw new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'Only a Reviewer, an Administrator, or this use case\'s Security Owner can review a blocked request.' },
    { action: 'BLOCKED_REVIEW_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: requestId });
}

interface Locked {
  r: RequestRow;
  t: TaskRow | undefined;
  a: ApprovalRow | undefined;
  useCaseId: string;
}
/** Locks the request (ascending order is trivial for one row), then its task and approval, after L1. */
async function lockBlocked(trx: Trx, requestId: string): Promise<Locked> {
  const r = await trx.selectFrom('action_requests').selectAll().where('id', '=', requestId).forUpdate().executeTakeFirst();
  if (!r) throw new GovernanceError(404, 'not_found');
  const agent = await trx.selectFrom('agents').select('use_case_id').where('id', '=', r.agent_id).executeTakeFirstOrThrow();
  const t = await trx.selectFrom('approval_tasks').selectAll().where('request_id', '=', requestId).orderBy('id').forUpdate().executeTakeFirst();
  const a = await trx.selectFrom('approvals').selectAll().where('request_id', '=', requestId).orderBy('id').forUpdate().executeTakeFirst();
  return { r, t, a, useCaseId: agent.use_case_id };
}

const evaluateCause = (c: BlockCause, ctx: { scopeValues: unknown; applicableRuleSet: unknown }): { result: Applicability; reasons: string[] } =>
  c.kind === 'RULE' ? ruleApplicability(c.old as RuleVersion | null, c.new as RuleVersion | null, ctx) : permissionApplicability(c.old as PermissionVersion | null, c.new as PermissionVersion | null, ctx);

/**
 * Re-evaluates a blocked request (R30.9 to R30.15), exclusive L1. Order of rules, all under the request's row lock:
 *  1. an expiry time that has passed wins: EXPIRED, with no re-evaluation (R30.16);
 *  2. a task or approval that is no longer PENDING or APPROVED: DENIED APPROVAL_INVALIDATED, never restored (R30.14);
 *  3. EVERY outstanding cause is evaluated again from its immutable snapshot and the request's stored context. Any APPLICABLE: DENIED
 *     APPROVAL_POLICY_CHANGED (R30.13). Else any UNDETERMINED, or no recorded cause at all: it stays BLOCKED (R30.15). Only when every cause is
 *     UNRELATED does it return to its previous status, and a clearing Decision records exactly which causes were cleared (R30.12).
 * A clean latest change never clears an older unresolved cause: all of them are in the list.
 */
export function reevaluateBlocked(deps: GovDeps, actor: Actor, requestId: string): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'ACTION_REQUEST', resourceId: requestId }, async (trx, who) => {
    const { r, t, a, useCaseId } = await lockBlocked(trx, requestId);
    await authorizeReview(trx, who, requestId, useCaseId);
    if (r.status !== 'BLOCKED_PENDING_REVIEW') throw new GovernanceError(409, 'NOT_BLOCKED', { request_status: r.status, explanation: `This request is ${r.status}, not blocked pending review.` });
    const now = await serverNow(trx, deps.clock);
    const audit = (result: string, extra: Record<string, unknown> = {}) =>
      insertAudit(trx, { requestId: r.id, correlationId: r.correlation_id, generation: r.environment_generation, actorId: who.id, actorType: 'USER', action: 'BLOCKED_REQUEST_REEVALUATED', resourceType: 'ACTION_REQUEST', resourceId: r.id, reasonCode: result, payload: { result, previous_status: r.previous_status, ...extra } });

    // 1. expiry wins, without a re-evaluation
    const ruleSet = a?.applicable_rule_set ?? (await trx.selectFrom('decisions').select('applicable_rule_set').where('request_id', '=', r.id).where('kind', '=', 'INITIAL').executeTakeFirst())?.applicable_rule_set;
    if (await expireIfDue(trx, r, t, a, now)) {
      await recordApplicabilityDecision(trx, r, { decision: 'DENY', primaryCode: 'APPROVAL_EXPIRED', findings: [{ code: 'EXPIRED_BEFORE_REEVALUATION' }], applicableRuleSet: ruleSet });
      await audit('EXPIRED');
      return { status: 200, body: { request_id: r.id, result: 'EXPIRED', request_status: 'EXPIRED' } };
    }
    const close = async (code: 'APPROVAL_POLICY_CHANGED' | 'APPROVAL_INVALIDATED', invalidation: 'APPLICABLE_POLICY_CHANGE' | 'REVIEWER', cause: Record<string, unknown>) =>
      closeLocked(trx, { requests: [r], tasks: new Map(t ? [[r.id, t]] : []), approvals: new Map(a ? [[r.id, a]] : []) }, { code, invalidation, cause }, who, deps.clock);

    // 2. the approval or task must still be live: a blocked request never revives an invalidated one
    const live = r.previous_status === 'AUTHORIZED' ? a?.status === 'APPROVED' : t?.status === 'PENDING';
    if (!live) {
      await recordApplicabilityDecision(trx, r, { decision: 'DENY', primaryCode: 'APPROVAL_INVALIDATED', findings: [{ code: 'APPROVAL_NO_LONGER_ACTIVE', detail: { task: t?.status ?? null, approval: a?.status ?? null } }], applicableRuleSet: ruleSet });
      const u = await trx.updateTable('action_requests').set({ status: 'DENIED', primary_reason_code: 'APPROVAL_INVALIDATED' }).where('id', '=', r.id).where('status', '=', 'BLOCKED_PENDING_REVIEW').executeTakeFirst();
      if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked');
      await audit('DENIED_APPROVAL_INVALIDATED');
      return { status: 200, body: { request_id: r.id, result: 'DENIED', reason: 'APPROVAL_INVALIDATED', request_status: 'DENIED' } };
    }

    // 3. every outstanding cause
    const causes = await outstandingCauses(trx, r.id);
    const ctx = { scopeValues: r.scope_values, applicableRuleSet: ruleSet };
    const results = causes.map((c) => ({ c, ...evaluateCause(c, ctx) }));
    const findings: ApplicabilityFinding[] = results.map((x) => ({ code: 'APPLICABILITY_RECHECK', cause_id: x.c.cause_id, result: x.result, reasons: x.reasons }));
    const combined: Applicability = causes.length === 0 ? 'UNDETERMINED' : combineApplicability(results.map((x) => x.result));
    const detail = { causes: results.map((x) => ({ cause_id: x.c.cause_id, result: x.result })), recorded_causes: causes.length };

    if (combined === 'APPLICABLE') {
      await recordApplicabilityDecision(trx, r, { decision: 'DENY', primaryCode: 'APPROVAL_POLICY_CHANGED', findings, applicableRuleSet: ruleSet });
      await close('APPROVAL_POLICY_CHANGED', 'APPLICABLE_POLICY_CHANGE', { reevaluation: true });
      await audit('DENIED_APPLICABLE_CHANGE', detail);
      return { status: 200, body: { request_id: r.id, result: 'DENIED', reason: 'APPROVAL_POLICY_CHANGED', request_status: 'DENIED' } };
    }
    if (combined === 'UNDETERMINED') {
      await recordApplicabilityDecision(trx, r, { decision: 'UNKNOWN_OR_INCOMPLETE', primaryCode: 'POLICY_APPLICABILITY_UNKNOWN', findings: causes.length ? findings : [{ code: 'APPLICABILITY_RECHECK', cause_id: 'none', result: 'UNDETERMINED', reasons: ['NO_RECORDED_CAUSE'] }], applicableRuleSet: ruleSet });
      await audit('STILL_BLOCKED', detail);
      return { status: 200, body: { request_id: r.id, result: 'STILL_BLOCKED', request_status: 'BLOCKED_PENDING_REVIEW', explanation: causes.length ? 'Applicability still cannot be determined for at least one change. The request stays blocked.' : 'No cause is recorded for this block, so applicability cannot be confirmed. The request stays blocked.' } };
    }
    // Every cause is UNRELATED: return to the previous status, only now, and record which causes were cleared.
    const back = r.previous_status === 'AUTHORIZED' ? 'AUTHORIZED' : 'AWAITING_APPROVAL';
    await recordApplicabilityDecision(trx, r, { decision: back === 'AUTHORIZED' ? 'ALLOW' : 'REQUIRE_APPROVAL', primaryCode: back === 'AUTHORIZED' ? null : 'HUMAN_APPROVAL_REQUIRED', findings: [...findings, { code: 'APPLICABILITY_CLEARED', cleared_cause_ids: causes.map((c) => c.cause_id) }], applicableRuleSet: ruleSet });
    const u = await trx.updateTable('action_requests').set({ status: back, previous_status: 'BLOCKED_PENDING_REVIEW', primary_reason_code: back === 'AUTHORIZED' ? null : 'HUMAN_APPROVAL_REQUIRED' }).where('id', '=', r.id).where('status', '=', 'BLOCKED_PENDING_REVIEW').executeTakeFirst();
    if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked');
    await audit('CLEARED', detail);
    // The request is still subject to FULL revalidation at the Execution Commit Point (R30.12, R13.12).
    return { status: 200, body: { request_id: r.id, result: 'CLEARED', request_status: back, note: 'It still goes through full revalidation before any execution.' } };
  });
}

/** R30.9, R30.17: invalidate the approval or task of a blocked request. The request becomes DENIED APPROVAL_INVALIDATED, in one transaction with its audit event. */
export function invalidateBlocked(deps: GovDeps, actor: Actor, requestId: string, reason: string): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'ACTION_REQUEST', resourceId: requestId }, async (trx, who) => {
    const { r, t, a, useCaseId } = await lockBlocked(trx, requestId);
    await authorizeReview(trx, who, requestId, useCaseId);
    if (r.status !== 'BLOCKED_PENDING_REVIEW') throw new GovernanceError(409, 'NOT_BLOCKED', { request_status: r.status, explanation: `This request is ${r.status}, not blocked pending review.` });
    const now = await serverNow(trx, deps.clock);
    if (await expireIfDue(trx, r, t, a, now)) return { status: 200, body: { request_id: r.id, result: 'EXPIRED', request_status: 'EXPIRED', explanation: 'Its expiry time had already passed, so it was recorded as expired.' } };
    const ruleSet = a?.applicable_rule_set ?? null;
    await recordApplicabilityDecision(trx, r, { decision: 'DENY', primaryCode: 'APPROVAL_INVALIDATED', findings: [{ code: 'REVIEWER_INVALIDATED', detail: { reason } }], applicableRuleSet: ruleSet, decidedBy: 'HUMAN' });
    await closeLocked(trx, { requests: [r], tasks: new Map(t ? [[r.id, t]] : []), approvals: new Map(a ? [[r.id, a]] : []) }, { code: 'APPROVAL_INVALIDATED', invalidation: 'REVIEWER', cause: { reason } }, who, deps.clock);
    await insertAudit(trx, { requestId: r.id, correlationId: r.correlation_id, generation: r.environment_generation, actorId: who.id, actorType: 'USER', action: 'BLOCKED_REQUEST_INVALIDATED', resourceType: 'ACTION_REQUEST', resourceId: r.id, reasonCode: 'APPROVAL_INVALIDATED', payload: { reason } });
    return { status: 200, body: { request_id: r.id, result: 'INVALIDATED', request_status: 'DENIED' } };
  });
}
