import type { OwnersBody } from '@pgg/core';
import type { Actor, OwnerRole } from '../approvals/approvals';
import { OWNER_ROLE_LABEL } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import type { Clock } from '../time';
import { closeInScope, scopeOf } from './closure';
import { recordConfigVersion } from './config-state';
import { GovernanceError, hasRole, runGovernance, type GovDeps, type GovResult } from './common';
import { applyUseCaseLifecycle, type Lifecycle } from './lifecycle';

const ROLES: OwnerRole[] = ['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER'];

export interface OwnerChangeResult {
  changedRoles: OwnerRole[];
  versionAfter: number;
  denied: number;
  expired: number;
}

/**
 * Atomic owner replacement for one use case (R6.2, R6.3, R6.4, R6.8, R12.22). Requires exclusive L1. The caller is a path that already
 * authorized an Administrator. A role's holder may be replaced or, only when the use case is not ACTIVE after this operation, removed.
 * Every task and unconsumed approval that needs a role whose holder changed is invalidated, and its request DENIED APPROVAL_INVALIDATED,
 * in this transaction. The use-case version increments (R5.6).
 */
export async function changeOwnersTx(
  trx: Trx,
  who: Actor,
  useCaseId: string,
  assignments: { role: OwnerRole; account_id: string | null }[],
  newStatus: Lifecycle | undefined,
  reason: string,
  clock?: Clock,
): Promise<OwnerChangeResult> {
  const uc = await trx.selectFrom('use_cases').selectAll().where('id', '=', useCaseId).executeTakeFirst();
  if (!uc) throw new GovernanceError(404, 'not_found');
  const current = new Map((await trx.selectFrom('use_case_owners').select(['role', 'account_id']).where('use_case_id', '=', useCaseId).execute()).map((r) => [r.role as OwnerRole, r.account_id]));
  const seen = new Set<string>();
  const wanted = new Map<OwnerRole, string | null>();
  for (const a of assignments) {
    if (seen.has(a.role)) throw new GovernanceError(400, 'validation_error', { details: [{ field: 'assignments', message: `role ${a.role} appears twice` }] });
    seen.add(a.role);
    wanted.set(a.role, a.account_id);
  }
  // R6.3: only an individual, active human account that holds the matching role label can be an Accountable Owner.
  for (const [role, accountId] of wanted) {
    if (accountId === null) continue;
    const acct = await trx.selectFrom('accounts').select(['id', 'roles', 'active']).where('id', '=', accountId).executeTakeFirst();
    if (!acct || !acct.active || !acct.roles.includes(OWNER_ROLE_LABEL[role])) {
      throw new GovernanceError(422, 'OWNER_NOT_ELIGIBLE', { role, explanation: `The ${OWNER_ROLE_LABEL[role]} must be an active individual user account that holds the ${OWNER_ROLE_LABEL[role]} role. Agents and unknown accounts are not accepted.` });
    }
  }
  const final = new Map<OwnerRole, string>(current);
  const changed: OwnerRole[] = [];
  for (const [role, accountId] of wanted) {
    if (accountId === null) {
      if (final.has(role)) {
        final.delete(role);
        changed.push(role);
      }
    } else if (final.get(role) !== accountId) {
      final.set(role, accountId);
      changed.push(role);
    }
  }
  const targetStatus = newStatus ?? (uc.status as Lifecycle);
  const missing = ROLES.filter((r) => !final.has(r));
  // R6.8 and R6.2: an ACTIVE use case never has an unassigned required owner after the operation.
  if (targetStatus === 'ACTIVE' && missing.length) {
    throw new GovernanceError(409, 'OWNER_REQUIRED', {
      missing_roles: missing,
      explanation: `${missing.map((r) => OWNER_ROLE_LABEL[r]).join(', ')} would be unassigned on an ACTIVE use case. Assign a replacement in the same operation, or set the use case to a status other than ACTIVE in it.`,
    });
  }
  if (!changed.length && (newStatus === undefined || newStatus === uc.status)) throw new GovernanceError(409, 'NO_CHANGE', { explanation: 'Nothing would change.' });

  let denied = 0;
  let expired = 0;
  let version = uc.version;
  let statusChanged = false;
  // A status change comes first: leaving ACTIVE closes everything of the use case (USE_CASE_NOT_ACTIVE).
  if (newStatus !== undefined && newStatus !== uc.status) {
    const c = await applyUseCaseLifecycle(trx, who, uc, newStatus, reason, clock);
    denied += c?.denied.length ?? 0;
    expired += c?.expired.length ?? 0;
    version += 1; // the lifecycle helper already stored this increment
    statusChanged = true;
  }
  for (const role of changed) {
    const prev = current.get(role) ?? null;
    const next = final.get(role) ?? null;
    if (next === null) await trx.deleteFrom('use_case_owners').where('use_case_id', '=', useCaseId).where('role', '=', role).execute();
    else if (prev === null) await trx.insertInto('use_case_owners').values({ use_case_id: useCaseId, role, account_id: next }).execute();
    else await trx.updateTable('use_case_owners').set({ account_id: next }).where('use_case_id', '=', useCaseId).where('role', '=', role).execute();
    const c = await closeInScope(trx, scopeOf.ownerRole(useCaseId, role), { code: 'APPROVAL_INVALIDATED', invalidation: 'OWNER_CHANGE', cause: { use_case_id: useCaseId, role } }, who, clock);
    denied += c.denied.length;
    expired += c.expired.length;
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'OWNER_REASSIGNED', resourceType: 'USE_CASE', resourceId: useCaseId,
      payload: { role, previous_owner: prev, new_owner: next, reason, denied: c.denied.length, expired: c.expired.length },
    });
  }
  if (changed.length) {
    // R5.6: an owner change increments the use-case version. One operation is one increment, even with a status change in it.
    if (!statusChanged) {
      version += 1;
      await trx.updateTable('use_cases').set({ version }).where('id', '=', useCaseId).execute();
    }
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'USE_CASE_VERSION_CHANGED', resourceType: 'USE_CASE', resourceId: useCaseId,
      payload: { version_before: uc.version, version_after: version, cause: 'OWNER_CHANGE', reason },
    });
  }
  return { changedRoles: changed, versionAfter: version, denied, expired };
}

/** `POST /governance/owners`: Administrator only (R6.1). */
export function reassignOwners(deps: GovDeps, actor: Actor, body: OwnersBody): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'USE_CASE', resourceId: body.use_case_id }, async (trx, who) => {
    if (!hasRole(who, 'Administrator')) {
      throw new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'Only an Administrator can change Accountable Owners.' }, { action: 'OWNER_CHANGE_REJECTED', resourceType: 'USE_CASE', resourceId: body.use_case_id });
    }
    const r = await changeOwnersTx(trx, who, body.use_case_id, body.assignments, body.new_status, body.reason, deps.clock);
    await recordConfigVersion(trx, who);
    return { status: 200, body: { use_case_id: body.use_case_id, changed_roles: r.changedRoles, use_case_version: r.versionAfter, denied_requests: r.denied, expired_requests: r.expired } };
  });
}
