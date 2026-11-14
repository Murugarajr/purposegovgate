import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import { GovernanceError, hasRole, runGovernance, type GovDeps, type GovResult } from './common';
import { latestConfigVersion, recordConfigVersion } from './config-state';
import { permissionV } from './config-plan';
import { applyPolicyChanges } from './policy-changes';

/** `POST /governance/permissions/revoke` (Administrator, R8.9). A revoked Permission is permanent; it is never reinstated (R30.6). */
export function revokePermission(deps: GovDeps, actor: Actor, permissionId: string, reason: string): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'PERMISSION', resourceId: permissionId }, async (trx, who) => {
    if (!hasRole(who, 'Administrator')) {
      throw new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'Only an Administrator can revoke a Permission.' }, { action: 'PERMISSION_REVOKE_REJECTED', resourceType: 'PERMISSION', resourceId: permissionId });
    }
    const p = await trx.selectFrom('permissions').selectAll().where('id', '=', permissionId).executeTakeFirst();
    if (!p) throw new GovernanceError(404, 'not_found');
    if (p.status === 'REVOKED') throw new GovernanceError(409, 'ALREADY_REVOKED', { explanation: 'This Permission is already revoked.' });
    const asDoc = (status: string) => ({
      ...p, valid_from: new Date(p.valid_from).toISOString(), valid_until: new Date(p.valid_until).toISOString(), status,
    });
    const nextVersion = (await latestConfigVersion(trx)) + 1;
    await trx.updateTable('permissions').set({ status: 'REVOKED' }).where('id', '=', permissionId).execute();
    // R30.6: revoking a Permission that authorizes an open request is an Applicable Policy Change for that request.
    const result = await applyPolicyChanges(trx, who, [{ kind: 'PERMISSION', id: p.id, agentId: p.agent_id, old: permissionV(asDoc(p.status)), new: permissionV(asDoc('REVOKED')) }], { configVersion: nextVersion, reason }, deps.clock);
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'PERMISSION_REVOKED', resourceType: 'PERMISSION', resourceId: p.id,
      payload: { reason, agent_id: p.agent_id, resource_id: p.resource_id, previous_status: p.status, denied: result.denied.length, blocked: result.newlyBlocked.length + result.stillBlocked.length, expired: result.expired.length },
    });
    const configVersion = await recordConfigVersion(trx, who);
    if (configVersion !== nextVersion) throw new Error('configuration version moved while locked');
    return { status: 200, body: { permission_id: p.id, status: 'REVOKED', config_version: configVersion, denied_requests: result.denied.length, blocked_requests: result.newlyBlocked.length + result.stillBlocked.length, expired_requests: result.expired.length } };
  });
}
