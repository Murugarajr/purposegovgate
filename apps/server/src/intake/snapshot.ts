import type { EvalRequest, FieldDef, RegistrySnapshot } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';

/**
 * Loads everything the pure policy engine may look at. It must run after the governance lock was granted, so that every
 * statement here sees all governance changes committed before it (design 3.2.2).
 */
export async function loadRegistrySnapshot(
  trx: Trx,
  args: { integrationId: string; req: EvalRequest },
): Promise<{ snapshot: RegistrySnapshot; integration: { id: string; agentId: string } | null }> {
  const { req } = args;
  const integration = await trx
    .selectFrom('integrations')
    .select(['id', 'agent_id'])
    .where('id', '=', args.integrationId)
    .where('status', '=', 'ACTIVE')
    .executeTakeFirst();

  const agentRow = integration
    ? await trx.selectFrom('agents').selectAll().where('id', '=', integration.agent_id).executeTakeFirst()
    : undefined;
  const useCaseRow = agentRow
    ? await trx.selectFrom('use_cases').selectAll().where('id', '=', agentRow.use_case_id).executeTakeFirst()
    : undefined;

  let dataset: RegistrySnapshot['dataset'] = null;
  let tool: RegistrySnapshot['tool'] = null;
  const linked = async (assetType: 'DATASET' | 'TOOL', assetId: string): Promise<boolean> => {
    if (!agentRow) return false;
    const r = await trx
      .selectFrom('use_case_assets')
      .select('asset_id')
      .where('use_case_id', '=', agentRow.use_case_id)
      .where('asset_type', '=', assetType)
      .where('asset_id', '=', assetId)
      .executeTakeFirst();
    return !!r;
  };
  if (req.resourceType === 'DATASET') {
    const ds = await trx.selectFrom('datasets').selectAll().where('id', '=', req.resourceId).executeTakeFirst();
    if (ds) {
      dataset = {
        id: ds.id,
        name: ds.name,
        version: ds.version,
        status: ds.status,
        fields: ds.fields as FieldDef[],
        linkedToUseCase: await linked('DATASET', ds.id),
      };
    }
  } else {
    const t = await trx.selectFrom('tools').selectAll().where('id', '=', req.resourceId).executeTakeFirst();
    if (t) {
      tool = {
        id: t.id,
        name: t.name,
        version: t.version,
        status: t.status,
        operation: t.operation,
        riskLevel: t.risk_level,
        linkedToUseCase: await linked('TOOL', t.id),
      };
    }
  }

  const perms = agentRow
    ? await trx
        .selectFrom('permissions')
        .selectAll()
        .where('agent_id', '=', agentRow.id)
        .where('resource_type', '=', req.resourceType)
        .where('resource_id', '=', req.resourceId)
        .execute()
    : [];
  // R27.6: an open Action Category suspension for this use case and operation type. Read after L1 was granted, like everything here.
  const categorySuspension = agentRow
    ? await trx
        .selectFrom('suspensions')
        .select('suspension_id')
        .where('target_type', '=', 'ACTION_CATEGORY')
        .where('use_case_id', '=', agentRow.use_case_id)
        .where('operation', '=', req.operation)
        .where('resumed_at', 'is', null)
        .executeTakeFirst()
    : undefined;
  const rules = await trx.selectFrom('policy_rules').selectAll().execute();
  const pv = await sql<{ version: string }>`select version from policy_versions order by created_at desc, version desc limit 1`.execute(trx);

  const snapshot: RegistrySnapshot = {
    agent: agentRow
      ? {
          id: agentRow.id,
          name: agentRow.name,
          version: agentRow.version,
          status: agentRow.status,
          useCaseId: agentRow.use_case_id,
          environment: agentRow.environment,
          approvedPurpose: agentRow.approved_purpose,
        }
      : null,
    useCase: useCaseRow ? { id: useCaseRow.id, status: useCaseRow.status, riskTier: useCaseRow.risk_tier } : null,
    dataset,
    tool,
    permissions: perms.map((p) => ({
      id: p.id,
      agentId: p.agent_id,
      resourceType: p.resource_type,
      resourceId: p.resource_id,
      resourceVersions: p.resource_versions,
      purpose: p.purpose,
      operation: p.operation,
      environment: p.environment,
      allowedFields: p.allowed_fields,
      validFrom: new Date(p.valid_from),
      validUntil: new Date(p.valid_until),
      status: p.status,
    })),
    categorySuspended: !!categorySuspension,
    policyVersion: pv.rows[0]?.version ?? '(none)',
    rules: rules.map((r) => ({
      ruleId: r.rule_id,
      revision: r.revision,
      scope: {
        agent: r.scope_agent,
        useCase: r.scope_use_case,
        purpose: r.scope_purpose,
        resource: r.scope_resource,
        operation: r.scope_operation,
        environment: r.scope_environment,
      },
      effect: (r.enforcement as { effect: 'REQUIRE_APPROVAL' | 'DENY' }).effect,
      approverRole: (r.enforcement as { approver_role?: 'BUSINESS_OWNER' | 'DATA_OWNER' | 'SECURITY_OWNER' | 'LEGAL_OWNER' }).approver_role,
    })),
  };
  return { snapshot, integration: integration ? { id: integration.id, agentId: integration.agent_id } : null };
}
