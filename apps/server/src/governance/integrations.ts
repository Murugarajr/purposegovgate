import { uuidv7, type IntegrationRegister } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import { closeInScope, scopeOf } from './closure';
import { GovernanceError, hasRole, runGovernance, type GovDeps, type GovResult } from './common';
// R2.3 and R2.4: an Administrator registers an Integration's METADATA through the application. This module never creates, returns, stores or
// logs a credential. A registered integration cannot authenticate until the operator issues a credential on the server (integration-credentials.ts).
// Integrations are not part of the governance document: configuration apply and export never see them.
/**
 * Reason Code used when retirement closes an open local request. The approved glossary has no code that means "the integration this request was
 * submitted through was retired". AGENT_NOT_REGISTERED ("no registered agent matches the authenticated caller") is the closest existing one, and
 * it is the code the evaluator already returns when an integration is not ACTIVE (the agent cannot be derived from the credential, R9.1). The audit
 * payload of every closed request states `closure: INTEGRATION_RETIRED`. A dedicated code would need a requirements decision.
 */
export const INTEGRATION_RETIRED_CLOSURE_CODE = 'AGENT_NOT_REGISTERED' as const;
const notAdmin = (action: string, resourceId: string) =>
  new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'Only an Administrator can register or retire an integration.' }, { action, resourceType: 'INTEGRATION', resourceId });
/** Fields of an integration that are safe to return and show. The credential hash is never selected here. */
export const integrationView = (r: { id: string; name: string; description: string; agent_id: string; vendor_id: string | null; version: string | null; owner_account_id: string | null; status: string; has_credential: boolean }) => ({
  id: r.id, name: r.name, description: r.description, agent_id: r.agent_id, vendor_id: r.vendor_id, version: r.version, owner_account_id: r.owner_account_id,
  status: r.status, credential: r.has_credential ? 'ISSUED' : 'NOT_ISSUED',
});
/** `POST /governance/integrations`. Administrator only, exclusive L1, one transaction with its Audit Event. */
export function registerIntegration(deps: GovDeps, actor: Actor, body: IntegrationRegister): Promise<GovResult> {
  const id = uuidv7();
  return runGovernance(deps, actor, { resourceType: 'INTEGRATION', resourceId: '(not created)' }, async (trx, who) => {
    if (!hasRole(who, 'Administrator')) throw notAdmin('INTEGRATION_REGISTER_REJECTED', '(not created)');
    // References are read after L1 was granted. Each problem is listed (R2.4 spirit), none is applied.
    const problems: { field: string; code: string; message: string }[] = [];
    const vendor = await trx.selectFrom('vendors').select(['id', 'status']).where('id', '=', body.vendor_id).executeTakeFirst();
    if (!vendor) problems.push({ field: 'vendor_id', code: 'UNKNOWN_REFERENCE', message: 'no such registered Vendor' });
    else if (vendor.status !== 'ACTIVE' && body.status === 'ACTIVE') problems.push({ field: 'vendor_id', code: 'VENDOR_NOT_ACTIVE', message: 'this Vendor is RETIRED' });
    const agent = await trx.selectFrom('agents').select(['id', 'status']).where('id', '=', body.agent_id).executeTakeFirst();
    if (!agent) problems.push({ field: 'agent_id', code: 'UNKNOWN_REFERENCE', message: 'no such registered Agent' });
    else if (agent.status === 'RETIRED' && body.status === 'ACTIVE') problems.push({ field: 'agent_id', code: 'AGENT_RETIRED', message: 'this Agent is RETIRED' });
    const owner = await trx.selectFrom('accounts').select(['id', 'active']).where('id', '=', body.owner_account_id).executeTakeFirst();
    if (!owner || !owner.active) problems.push({ field: 'owner_account_id', code: 'UNKNOWN_REFERENCE', message: 'no such active account' });
    if (problems.length) {
      throw new GovernanceError(422, 'INTEGRATION_INVALID', { explanation: 'The integration was not registered. Fix the listed fields.', problems },
        { action: 'INTEGRATION_REGISTER_REJECTED', resourceType: 'INTEGRATION', resourceId: '(not created)', payload: { fields: problems.map((p) => p.field) } });
    }
    await trx.insertInto('integrations').values({
      id, name: body.name, description: body.description, agent_id: body.agent_id, vendor_id: body.vendor_id, version: body.version,
      owner_account_id: body.owner_account_id, registered_by: who.id, status: body.status,
      // key_hash is deliberately absent: the application role cannot write it, and the new integration cannot authenticate yet.
    }).execute();
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'INTEGRATION_REGISTERED', resourceType: 'INTEGRATION', resourceId: id,
      payload: { integration_id: id, name: body.name, vendor_id: body.vendor_id, version: body.version, owner_account_id: body.owner_account_id, agent_id: body.agent_id, status: body.status, key_state: 'NOT_ISSUED' },
    });
    return { status: 201, body: { integration: integrationView({ ...body, id, vendor_id: body.vendor_id, has_credential: false }), credential: 'NOT_ISSUED', next_step: 'The operator must issue a credential on the server before this integration can authenticate. No key is shown here.' } };
  });
}
/**
 * `POST /governance/integrations/:id/retire`. Retirement is final and is the only way to end an integration (there is no delete, R2.6). Under exclusive
 * L1 the state is re-read, the status becomes RETIRED, and every open LOCAL request of the integration is closed with its task and approval invalidated.
 * Completed effects, stored receipts and all evidence stay. Hosted-model requests are left to their own release-time contract. Nothing is ever restored.
 * One transaction: if any audit write fails, the retirement and every invalidation roll back.
 */
export function retireIntegration(deps: GovDeps, actor: Actor, integrationId: string, reason: string): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'INTEGRATION', resourceId: integrationId }, async (trx, who) => {
    if (!hasRole(who, 'Administrator')) throw notAdmin('INTEGRATION_RETIRE_REJECTED', integrationId);
    const row = await trx.selectFrom('integrations').select(['id', 'name', 'status', 'key_hash']).where('id', '=', integrationId).forUpdate().executeTakeFirst();
    if (!row) throw new GovernanceError(404, 'not_found');
    if (row.status === 'RETIRED') throw new GovernanceError(409, 'ALREADY_RETIRED', { explanation: 'This integration is already retired. Retirement is final.' });
    await trx.updateTable('integrations').set({ status: 'RETIRED' }).where('id', '=', integrationId).execute();
    const closed = await closeInScope(
      trx,
      scopeOf.integration(integrationId),
      { code: INTEGRATION_RETIRED_CLOSURE_CODE, invalidation: 'LIFECYCLE', cause: { integration_id: integrationId, closure: 'INTEGRATION_RETIRED' } },
      who,
      deps.clock,
    );
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'INTEGRATION_RETIRED', resourceType: 'INTEGRATION', resourceId: integrationId,
      payload: { integration_id: integrationId, reason, previous_status: 'ACTIVE', new_status: 'RETIRED', key_was_issued: row.key_hash !== null, denied: closed.denied.length, expired: closed.expired.length },
    });
    return { status: 200, body: { integration_id: integrationId, status: 'RETIRED', denied_requests: closed.denied.length, expired_requests: closed.expired.length } };
  });
}
