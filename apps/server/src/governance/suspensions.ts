import { uuidv7, type SuspensionTarget } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { isCurrentOwner } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import { serverNow, type Clock } from '../time';
import { closeInScope, scopeOf } from './closure';
import { recordConfigVersion } from './config-state';
import { GovernanceError, hasRole, runGovernance, runSharedGovernance, type GovDeps, type GovResult } from './common';

const notAuthorized = (action: string, resourceType: string, resourceId: string, payload: Record<string, unknown> = {}) =>
  new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'You are not authorized to do this for this use case.' }, { action, resourceType, resourceId, payload });

/** R27.3: an Administrator for anything; a Security Owner only for use cases where they are the assigned Security Owner. */
async function authorizeSuspend(trx: Trx, who: Actor, useCaseId: string, rejected: { action: string; resourceType: string; resourceId: string }): Promise<void> {
  if (hasRole(who, 'Administrator')) return;
  if (hasRole(who, 'Security Owner') && (await isCurrentOwner(trx, { useCaseId, role: 'SECURITY_OWNER', accountId: who.id }))) return;
  throw notAuthorized(rejected.action, rejected.resourceType, rejected.resourceId, { use_case_id: useCaseId });
}

/** Applies a suspension inside an open exclusive-L1 transaction: record, change state, close every open request in scope, audit. */
export async function applySuspension(trx: Trx, who: Actor, target: SuspensionTarget, clock?: Clock, via?: { suspensionRequestId: string }) {
  const now = await serverNow(trx, clock);
  const suspensionId = uuidv7();
  if (target.target_type === 'AGENT') {
    const agent = await trx.selectFrom('agents').selectAll().where('id', '=', target.agent_id).executeTakeFirst();
    if (!agent) throw new GovernanceError(404, 'not_found');
    await authorizeSuspend(trx, who, agent.use_case_id, { action: 'SUSPENSION_REJECTED', resourceType: 'AGENT', resourceId: agent.id });
    if (agent.status === 'SUSPENDED') throw new GovernanceError(409, 'ALREADY_SUSPENDED', { explanation: 'This agent is already suspended.' });
    if (agent.status !== 'ACTIVE') throw new GovernanceError(409, 'AGENT_NOT_ACTIVE_STATE', { explanation: `Only an ACTIVE agent can be suspended (this one is ${agent.status}).` });
    await trx.insertInto('suspensions').values({
      suspension_id: suspensionId, target_type: 'AGENT', agent_id: agent.id, use_case_id: null, operation: null,
      reason: target.reason, suspended_by: who.id, suspended_at: now, resumed_by: null, resumed_at: null, resume_reason: null,
    }).execute();
    await trx.updateTable('agents').set({ status: 'SUSPENDED' }).where('id', '=', agent.id).execute();
    const closed = await closeInScope(trx, scopeOf.agent(agent.id), { code: 'AGENT_NOT_ACTIVE', invalidation: 'SUSPENSION', cause: { suspension_id: suspensionId } }, who, clock);
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'AGENT_SUSPENDED', resourceType: 'AGENT', resourceId: agent.id,
      payload: { suspension_id: suspensionId, reason: target.reason, previous_status: 'ACTIVE', new_status: 'SUSPENDED', denied: closed.denied.length, expired: closed.expired.length, ...(via ? { suspension_request_id: via.suspensionRequestId } : {}) },
    });
    await recordConfigVersion(trx, who); // the agent's status is part of the governance document
    return { suspensionId, closed };
  }
  const uc = await trx.selectFrom('use_cases').select(['id', 'status']).where('id', '=', target.use_case_id).executeTakeFirst();
  if (!uc) throw new GovernanceError(404, 'not_found');
  await authorizeSuspend(trx, who, uc.id, { action: 'SUSPENSION_REJECTED', resourceType: 'USE_CASE', resourceId: uc.id });
  const open = await trx.selectFrom('suspensions').select('suspension_id').where('target_type', '=', 'ACTION_CATEGORY').where('use_case_id', '=', uc.id).where('operation', '=', target.operation).where('resumed_at', 'is', null).executeTakeFirst();
  if (open) throw new GovernanceError(409, 'ALREADY_SUSPENDED', { explanation: 'This action category is already suspended.' });
  await trx.insertInto('suspensions').values({
    suspension_id: suspensionId, target_type: 'ACTION_CATEGORY', agent_id: null, use_case_id: uc.id, operation: target.operation,
    reason: target.reason, suspended_by: who.id, suspended_at: now, resumed_by: null, resumed_at: null, resume_reason: null,
  }).execute();
  const closed = await closeInScope(trx, scopeOf.category(uc.id, target.operation), { code: 'ACTION_CATEGORY_SUSPENDED', invalidation: 'SUSPENSION', cause: { suspension_id: suspensionId } }, who, clock);
  await insertAudit(trx, {
    actorId: who.id, actorType: 'USER', action: 'ACTION_CATEGORY_SUSPENDED', resourceType: 'USE_CASE', resourceId: uc.id,
    payload: { suspension_id: suspensionId, operation: target.operation, reason: target.reason, denied: closed.denied.length, expired: closed.expired.length, ...(via ? { suspension_request_id: via.suspensionRequestId } : {}) },
  });
  return { suspensionId, closed };
}

export function suspend(deps: GovDeps, actor: Actor, target: SuspensionTarget): Promise<GovResult> {
  const rt = target.target_type === 'AGENT' ? { resourceType: 'AGENT', resourceId: target.agent_id } : { resourceType: 'USE_CASE', resourceId: target.use_case_id };
  return runGovernance(deps, actor, rt, async (trx, who) => {
    const r = await applySuspension(trx, who, target, deps.clock);
    return { status: 200, body: { suspension_id: r.suspensionId, denied_requests: r.closed.denied.length, expired_requests: r.closed.expired.length } };
  });
}

/** R27.12, R27.15, R27.20: resume returns only a SUSPENDED agent or category to ACTIVE. It restores no Permission, approval or task. */
export function resume(deps: GovDeps, actor: Actor, suspensionId: string, reason: string): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'SUSPENSION', resourceId: suspensionId }, async (trx, who) => {
    const s = await trx.selectFrom('suspensions').selectAll().where('suspension_id', '=', suspensionId).forUpdate().executeTakeFirst();
    if (!s) throw new GovernanceError(404, 'not_found');
    let useCaseId = s.use_case_id;
    let agentResumed = false;
    if (s.target_type === 'AGENT') {
      const agent = await trx.selectFrom('agents').select(['id', 'status', 'use_case_id']).where('id', '=', s.agent_id!).executeTakeFirstOrThrow();
      useCaseId = agent.use_case_id;
      await authorizeSuspend(trx, who, useCaseId, { action: 'RESUME_REJECTED', resourceType: 'SUSPENSION', resourceId: suspensionId });
      if (s.resumed_at) throw new GovernanceError(409, 'NOT_SUSPENDED', { explanation: 'This suspension was already lifted.' });
      if (agent.status !== 'SUSPENDED') throw new GovernanceError(409, 'NOT_SUSPENDED', { explanation: `Only a SUSPENDED agent can be resumed (this one is ${agent.status}).` });
      await trx.updateTable('agents').set({ status: 'ACTIVE' }).where('id', '=', agent.id).execute();
      agentResumed = true;
    } else {
      await authorizeSuspend(trx, who, useCaseId!, { action: 'RESUME_REJECTED', resourceType: 'SUSPENSION', resourceId: suspensionId });
      if (s.resumed_at) throw new GovernanceError(409, 'NOT_SUSPENDED', { explanation: 'This suspension was already lifted.' });
    }
    await trx.updateTable('suspensions').set({ resumed_by: who.id, resumed_at: await serverNow(trx, deps.clock), resume_reason: reason }).where('suspension_id', '=', suspensionId).execute();
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: s.target_type === 'AGENT' ? 'AGENT_RESUMED' : 'ACTION_CATEGORY_RESUMED',
      resourceType: s.target_type === 'AGENT' ? 'AGENT' : 'USE_CASE', resourceId: (s.target_type === 'AGENT' ? s.agent_id : s.use_case_id)!,
      payload: { suspension_id: suspensionId, reason, restored_permissions: 0, restored_approvals: 0 },
    });
    if (agentResumed) await recordConfigVersion(trx, who);
    return { status: 200, body: { suspension_id: suspensionId, resumed: true, note: 'Nothing was restored. A new request, and a new approval where required, is needed.' } };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Suspension Requests (R27.9, R27.11): no enforcement effect, shared L1
// ---------------------------------------------------------------------------------------------------------------------
const REQUESTER_ROLES = [
  ['Business Owner', 'BUSINESS_OWNER'],
  ['Data Owner', 'DATA_OWNER'],
  ['Legal Owner', 'LEGAL_OWNER'],
] as const;

export function submitSuspensionRequest(deps: GovDeps, actor: Actor, target: SuspensionTarget): Promise<GovResult> {
  const rt = target.target_type === 'AGENT' ? { resourceType: 'AGENT', resourceId: target.agent_id } : { resourceType: 'USE_CASE', resourceId: target.use_case_id };
  return runSharedGovernance(deps, actor, rt, async (trx, who) => {
    let useCaseId: string;
    if (target.target_type === 'AGENT') {
      const a = await trx.selectFrom('agents').select(['id', 'use_case_id']).where('id', '=', target.agent_id).executeTakeFirst();
      if (!a) throw new GovernanceError(404, 'not_found');
      useCaseId = a.use_case_id;
    } else {
      const u = await trx.selectFrom('use_cases').select('id').where('id', '=', target.use_case_id).executeTakeFirst();
      if (!u) throw new GovernanceError(404, 'not_found');
      useCaseId = u.id;
    }
    let ok = false;
    for (const [label, role] of REQUESTER_ROLES) if (hasRole(who, label) && (await isCurrentOwner(trx, { useCaseId, role, accountId: who.id }))) ok = true;
    if (!ok) throw notAuthorized('SUSPENSION_REQUEST_REJECTED', rt.resourceType, rt.resourceId, { use_case_id: useCaseId });
    const id = uuidv7();
    await trx.insertInto('suspension_requests').values({
      id, target_type: target.target_type, agent_id: target.target_type === 'AGENT' ? target.agent_id : null, use_case_id: useCaseId,
      operation: target.target_type === 'ACTION_CATEGORY' ? target.operation : null, reason: target.reason, requested_by: who.id,
      decided_by: null, decided_at: null, applied_suspension_id: null,
    }).execute();
    await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'SUSPENSION_REQUEST_SUBMITTED', resourceType: 'SUSPENSION_REQUEST', resourceId: id, payload: { target: rt, use_case_id: useCaseId, reason: target.reason } });
    return { status: 201, body: { suspension_request_id: id, status: 'OPEN', note: 'A request has no enforcement effect until an authorized person applies a suspension.' } };
  });
}

export function withdrawSuspensionRequest(deps: GovDeps, actor: Actor, id: string): Promise<GovResult> {
  return runSharedGovernance(deps, actor, { resourceType: 'SUSPENSION_REQUEST', resourceId: id }, async (trx, who) => {
    const r = await trx.selectFrom('suspension_requests').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!r || r.requested_by !== who.id) throw new GovernanceError(404, 'not_found'); // another person's request is indistinguishable from a missing one
    if (r.status !== 'OPEN') throw new GovernanceError(409, 'NOT_OPEN', { explanation: `This request is already ${r.status}.` });
    await trx.updateTable('suspension_requests').set({ status: 'WITHDRAWN', decided_by: who.id, decided_at: await serverNow(trx, deps.clock) }).where('id', '=', id).execute();
    await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'SUSPENSION_REQUEST_WITHDRAWN', resourceType: 'SUSPENSION_REQUEST', resourceId: id });
    return { status: 200, body: { suspension_request_id: id, status: 'WITHDRAWN' } };
  });
}

export async function decideSuspensionRequest(deps: GovDeps, actor: Actor, id: string, decision: 'APPLY' | 'DECLINE', reason: string): Promise<GovResult> {
  if (decision === 'DECLINE') {
    return runSharedGovernance(deps, actor, { resourceType: 'SUSPENSION_REQUEST', resourceId: id }, async (trx, who) => {
      const r = await trx.selectFrom('suspension_requests').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw new GovernanceError(404, 'not_found');
      await authorizeSuspend(trx, who, r.use_case_id, { action: 'SUSPENSION_REQUEST_REJECTED', resourceType: 'SUSPENSION_REQUEST', resourceId: id });
      if (r.status !== 'OPEN') throw new GovernanceError(409, 'NOT_OPEN', { explanation: `This request is already ${r.status}.` });
      await trx.updateTable('suspension_requests').set({ status: 'DECLINED', decided_by: who.id, decided_at: await serverNow(trx, deps.clock) }).where('id', '=', id).execute();
      await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'SUSPENSION_REQUEST_DECLINED', resourceType: 'SUSPENSION_REQUEST', resourceId: id, payload: { reason } });
      return { status: 200, body: { suspension_request_id: id, status: 'DECLINED' } };
    });
  }
  // APPLY is a real suspension: exclusive L1.
  return runGovernance(deps, actor, { resourceType: 'SUSPENSION_REQUEST', resourceId: id }, async (trx, who) => {
    const r = await trx.selectFrom('suspension_requests').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!r) throw new GovernanceError(404, 'not_found');
    await authorizeSuspend(trx, who, r.use_case_id, { action: 'SUSPENSION_REQUEST_REJECTED', resourceType: 'SUSPENSION_REQUEST', resourceId: id });
    if (r.status !== 'OPEN') throw new GovernanceError(409, 'NOT_OPEN', { explanation: `This request is already ${r.status}.` });
    const target: SuspensionTarget = r.target_type === 'AGENT'
      ? { target_type: 'AGENT', agent_id: r.agent_id!, reason }
      : { target_type: 'ACTION_CATEGORY', use_case_id: r.use_case_id, operation: r.operation as never, reason };
    const applied = await applySuspension(trx, who, target, deps.clock, { suspensionRequestId: id });
    await trx.updateTable('suspension_requests').set({ status: 'APPLIED', decided_by: who.id, decided_at: await serverNow(trx, deps.clock), applied_suspension_id: applied.suspensionId }).where('id', '=', id).execute();
    await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'SUSPENSION_REQUEST_APPLIED', resourceType: 'SUSPENSION_REQUEST', resourceId: id, payload: { suspension_id: applied.suspensionId, reason } });
    return { status: 200, body: { suspension_request_id: id, status: 'APPLIED', suspension_id: applied.suspensionId, denied_requests: applied.closed.denied.length } };
  });
}
