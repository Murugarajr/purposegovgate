import { OWNER_ROLE_LABELS, RISK_TIER_LABEL, actionsNeedingApproval, type ApprovalAction } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { serverNow } from '../time';
import { listAlerts, type AlertDto } from './alerts';
import { canSeeUseCase, requestVisible, type Visibility } from './visibility';
// Agent list, Agent detail ("Coven registry", R1.7, R6.5, R6.7, R7.8), the permission summary ("Circle of reach", R8.11) and the dataset, tool and use case detail reads
// (R3.6, R4.7, R5.8). Every function returns null for an object the viewer may not see, and the caller answers exactly as it does for one that does not exist.
export interface AgentSummary {
  id: string;
  name: string;
  version: string;
  status: string;
  environment: string;
  useCase: { id: string; name: string };
  riskTier: string;
  riskTierLabel: string;
}
export async function listAgents(q: Trx, vis: Visibility, limit = 50): Promise<{ total: number; agents: AgentSummary[] }> {
  const rows = (
    await sql<{ id: string; name: string; version: string; status: string; environment: string; use_case_id: string; use_case: string; risk_tier: string }>`
      select a.id, a.name, a.version, a.status, a.environment, a.use_case_id, u.name as use_case, u.risk_tier from agents a join use_cases u on u.id = a.use_case_id order by a.name, a.id limit 500`.execute(q)
  ).rows.filter((r) => canSeeUseCase(vis, r.use_case_id));
  return {
    total: rows.length,
    agents: rows.slice(0, limit).map((r) => ({ id: r.id, name: r.name, version: r.version, status: r.status, environment: r.environment, useCase: { id: r.use_case_id, name: r.use_case }, riskTier: r.risk_tier, riskTierLabel: RISK_TIER_LABEL })),
  };
}
export interface PermissionLine {
  id: string;
  resourceType: 'DATASET' | 'TOOL';
  resource: string;
  resourceVersions: string[];
  purpose: string;
  operation: string;
  environment: string;
  /** Field NAMES only (never a value). NULL for a tool. */
  fields: string[] | null;
  validFrom: string;
  /** Expiry (R8.11). */
  validUntil: string;
  status: string;
}
async function permissionLines(q: Trx, agentId: string): Promise<PermissionLine[]> {
  const rows = (
    await sql<{ id: string; resource_type: 'DATASET' | 'TOOL'; resource_id: string; resource_versions: string[]; purpose: string; operation: string; environment: string; allowed_fields: string[] | null; valid_from: Date; valid_until: Date; status: string; name: string | null }>`
      select p.id, p.resource_type, p.resource_id, p.resource_versions, p.purpose, p.operation, p.environment, p.allowed_fields, p.valid_from, p.valid_until, p.status,
             coalesce(ds.name, t.name) as name
      from permissions p left join datasets ds on ds.id = p.resource_id and p.resource_type = 'DATASET' left join tools t on t.id = p.resource_id and p.resource_type = 'TOOL'
      where p.agent_id = ${agentId} order by p.resource_type, name, p.id limit 200`.execute(q)
  ).rows;
  return rows.map((p) => ({
    id: p.id, resourceType: p.resource_type, resource: p.name ?? 'unknown', resourceVersions: p.resource_versions, purpose: p.purpose, operation: p.operation, environment: p.environment,
    fields: p.allowed_fields, validFrom: new Date(p.valid_from).toISOString(), validUntil: new Date(p.valid_until).toISOString(), status: p.status,
  }));
}
export interface AgentScope {
  agent: AgentSummary;
  permissions: PermissionLine[];
  datasets: { name: string; fields: string[]; expires: string[] }[];
  tools: { name: string; operations: string[]; expires: string[] }[];
  /** The Policy Version the summary is read under. */
  policyVersion: string | null;
}
const latestPolicyVersion = async (q: Trx) =>
  (await sql<{ version: string }>`select version from policy_versions order by created_at desc, version desc limit 1`.execute(q)).rows[0]?.version ?? null;
async function agentSummary(q: Trx, vis: Visibility, id: string): Promise<AgentSummary | null> {
  const r = await sql<{ id: string; name: string; version: string; status: string; environment: string; use_case_id: string; use_case: string; risk_tier: string }>`
    select a.id, a.name, a.version, a.status, a.environment, a.use_case_id, u.name as use_case, u.risk_tier from agents a join use_cases u on u.id = a.use_case_id where a.id = ${id}`.execute(q);
  const a = r.rows[0];
  if (!a || !canSeeUseCase(vis, a.use_case_id)) return null;
  return { id: a.id, name: a.name, version: a.version, status: a.status, environment: a.environment, useCase: { id: a.use_case_id, name: a.use_case }, riskTier: a.risk_tier, riskTierLabel: RISK_TIER_LABEL };
}
/** `get_agent_scope` and the Scope view: the Agent's approved Datasets, fields, Tools, operations and expiry. */
export async function readAgentScope(q: Trx, vis: Visibility, id: string): Promise<AgentScope | null> {
  const agent = await agentSummary(q, vis, id);
  if (!agent) return null;
  const permissions = await permissionLines(q, id);
  const now = await serverNow(q);
  // The summary lists what is approved NOW: ACTIVE and not past its expiry. The full list above keeps every Permission with its status and expiry.
  const active = permissions.filter((p) => p.status === 'ACTIVE' && new Date(p.validUntil).getTime() > now.getTime());
  const dsMap = new Map<string, { name: string; fields: Set<string>; expires: Set<string> }>();
  const toolMap = new Map<string, { name: string; operations: Set<string>; expires: Set<string> }>();
  for (const p of active) {
    if (p.resourceType === 'DATASET') {
      const e = dsMap.get(p.resource) ?? { name: p.resource, fields: new Set<string>(), expires: new Set<string>() };
      for (const f of p.fields ?? []) e.fields.add(f);
      e.expires.add(p.validUntil);
      dsMap.set(p.resource, e);
    } else {
      const e = toolMap.get(p.resource) ?? { name: p.resource, operations: new Set<string>(), expires: new Set<string>() };
      e.operations.add(p.operation);
      e.expires.add(p.validUntil);
      toolMap.set(p.resource, e);
    }
  }
  return {
    agent, permissions, policyVersion: await latestPolicyVersion(q),
    datasets: [...dsMap.values()].map((e) => ({ name: e.name, fields: [...e.fields].sort(), expires: [...e.expires].sort() })),
    tools: [...toolMap.values()].map((e) => ({ name: e.name, operations: [...e.operations].sort(), expires: [...e.expires].sort() })),
  };
}
export interface AgentDetail {
  scope: AgentScope;
  description: string;
  approvedPurpose: string;
  /** Each person once, with every owner role they hold on this use case (R6.7). */
  owners: { person: { id: string; name: string }; roles: string[] }[];
  unassignedOwnerRoles: string[];
  highImpactActions: ApprovalAction[];
  recentActions: { requestId: string; status: string; decision: string | null; primaryReasonCode: string | null; resource: string | null; createdAt: string }[];
  alerts: AlertDto[];
  integrations: { id: string; name: string; status: string; version: string | null; owner: string | null }[];
}
/** The Agent detail view (R1.7). Recent actions and Alerts are filtered by the same visibility as everything else. */
export async function readAgentDetail(q: Trx, vis: Visibility, id: string): Promise<AgentDetail | null> {
  const scope = await readAgentScope(q, vis, id);
  if (!scope) return null;
  const useCaseId = scope.agent.useCase.id;
  const a = (await sql<{ description: string; approved_purpose: string }>`select description, approved_purpose from agents where id = ${id}`.execute(q)).rows[0]!;
  const ownerRows = (await sql<{ role: string; account_id: string; display_name: string }>`select o.role, o.account_id, ac.display_name from use_case_owners o join accounts ac on ac.id = o.account_id where o.use_case_id = ${useCaseId}`.execute(q)).rows;
  const byPerson = new Map<string, { person: { id: string; name: string }; roles: string[] }>();
  for (const o of ownerRows) {
    const e = byPerson.get(o.account_id) ?? { person: { id: o.account_id, name: o.display_name }, roles: [] };
    e.roles.push(OWNER_ROLE_LABELS[o.role] ?? o.role);
    byPerson.set(o.account_id, e);
  }
  const held = new Set(ownerRows.map((o) => o.role));
  const tools = (await sql<{ id: string; name: string; operation: string; risk_level: string }>`
    select t.id, t.name, t.operation, t.risk_level from tools t join use_case_assets l on l.asset_type = 'TOOL' and l.asset_id = t.id where l.use_case_id = ${useCaseId} and t.status = 'ACTIVE'`.execute(q)).rows;
  const rules = (await sql<{ rule_id: string; scope_use_case: string; scope_resource: string; scope_operation: string; enforcement: { effect?: string } }>`
    select rule_id, scope_use_case, scope_resource, scope_operation, enforcement from policy_rules`.execute(q)).rows;
  const recent = (
    await sql<{ id: string; status: string; decision: string | null; primary_reason_code: string | null; resource: string | null; created_at: Date }>`
      select r.id, r.status, d.decision, r.primary_reason_code, coalesce(ds.name, t.name) as resource, r.created_at
      from action_requests r join agents ag on ag.id = r.agent_id left join decisions d on d.request_id = r.id and d.kind = 'INITIAL'
        left join datasets ds on ds.id = r.resource_id left join tools t on t.id = r.resource_id
      where r.agent_id = ${id} and ${requestVisible(vis)} order by r.created_at desc, r.id limit 10`.execute(q)
  ).rows;
  const alerts = await listAlerts(q, vis, { agentId: id, activeOnly: true, limit: 10 });
  const integrations = (await sql<{ id: string; name: string; status: string; version: string | null; owner: string | null }>`
    select i.id, i.name, i.status, i.version, ac.display_name as owner from integrations i left join accounts ac on ac.id = i.owner_account_id where i.agent_id = ${id} order by i.name, i.id`.execute(q)).rows;
  return {
    scope, description: a.description, approvedPurpose: a.approved_purpose,
    owners: [...byPerson.values()], unassignedOwnerRoles: ['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER'].filter((r) => !held.has(r)).map((r) => OWNER_ROLE_LABELS[r]!),
    highImpactActions: actionsNeedingApproval(
      tools.map((t) => ({ id: t.id, name: t.name, operation: t.operation, riskLevel: t.risk_level })),
      rules.map((r) => ({ ruleId: r.rule_id, scopeUseCase: r.scope_use_case, scopeResource: r.scope_resource, scopeOperation: r.scope_operation, effect: r.enforcement?.effect ?? '' })),
      useCaseId,
    ),
    recentActions: recent.map((r) => ({ requestId: r.id, status: r.status, decision: r.decision, primaryReasonCode: r.primary_reason_code, resource: r.resource, createdAt: new Date(r.created_at).toISOString() })),
    alerts: alerts.items,
    integrations: integrations.map((i) => ({ id: i.id, name: i.name, status: i.status, version: i.version, owner: i.owner })),
  };
}
export type AssetKind = 'usecases' | 'datasets' | 'tools';
export interface AssetDetail {
  kind: AssetKind;
  id: string;
  name: string;
  riskTier?: string;
  riskTierLabel?: string;
  policyVersion: string | null;
  /** R3.6 and R4.7: which Agents hold Permissions, for which purpose, which fields, under which Policy Version. */
  holders: { agent: { id: string; name: string }; purpose: string; operation: string; fields: string[] | null; validUntil: string; status: string }[];
  /** R5.8: a Use Case's Agents, Datasets, Tools, Models, Vendors, Integrations and owners. */
  linked?: { agents: { id: string; name: string }[]; datasets: { id: string; name: string }[]; tools: { id: string; name: string }[]; models: { id: string; name: string }[]; vendors: { id: string; name: string }[]; integrations: { id: string; name: string }[] };
  owners?: { roleLabel: string; person: { id: string; name: string } | null }[];
}
export async function readAssetDetail(q: Trx, vis: Visibility, kind: AssetKind, id: string): Promise<AssetDetail | null> {
  const policyVersion = await latestPolicyVersion(q);
  if (kind === 'usecases') {
    const u = (await sql<{ id: string; name: string; risk_tier: string }>`select id, name, risk_tier from use_cases where id = ${id}`.execute(q)).rows[0];
    if (!u || !canSeeUseCase(vis, u.id)) return null;
    const assets = (type: string) => sql<{ id: string; name: string }>`select x.id, x.name from use_case_assets l join ${sql.table(type)} x on x.id = l.asset_id where l.use_case_id = ${id} and l.asset_type = ${type === 'datasets' ? 'DATASET' : type === 'tools' ? 'TOOL' : type === 'models' ? 'MODEL' : 'INTEGRATION'} order by x.name, x.id`.execute(q).then((r) => r.rows);
    const [datasets, tools, models, integrations] = await Promise.all([assets('datasets'), assets('tools'), assets('models'), assets('integrations')]);
    const agents = (await sql<{ id: string; name: string }>`select id, name from agents where use_case_id = ${id} order by name, id`.execute(q)).rows;
    const vendorIds = new Set<string>();
    for (const [t, rows] of [['models', models], ['tools', tools], ['integrations', integrations]] as const) {
      if (!rows.length) continue;
      const col = t === 'tools' ? 'provider_vendor_id' : 'vendor_id';
      const r = await sql<{ v: string | null }>`select ${sql.ref(col)} as v from ${sql.table(t)} where id = any(${rows.map((x) => x.id)}::uuid[])`.execute(q);
      for (const x of r.rows) if (x.v) vendorIds.add(x.v);
    }
    const vendors = vendorIds.size ? (await sql<{ id: string; name: string }>`select id, name from vendors where id = any(${[...vendorIds]}::uuid[]) order by name, id`.execute(q)).rows : [];
    const owners = (await sql<{ role: string; id: string; display_name: string }>`select o.role, ac.id, ac.display_name from use_case_owners o join accounts ac on ac.id = o.account_id where o.use_case_id = ${id}`.execute(q)).rows;
    const holders = (
      await sql<{ agent_id: string; agent: string; purpose: string; operation: string; allowed_fields: string[] | null; valid_until: Date; status: string }>`
        select p.agent_id, a.name as agent, p.purpose, p.operation, p.allowed_fields, p.valid_until, p.status from permissions p join agents a on a.id = p.agent_id where a.use_case_id = ${id} order by a.name, p.id limit 100`.execute(q)
    ).rows;
    return {
      kind, id, name: u.name, riskTier: u.risk_tier, riskTierLabel: RISK_TIER_LABEL, policyVersion,
      holders: holders.map((h) => ({ agent: { id: h.agent_id, name: h.agent }, purpose: h.purpose, operation: h.operation, fields: h.allowed_fields, validUntil: new Date(h.valid_until).toISOString(), status: h.status })),
      linked: { agents, datasets, tools, models, vendors, integrations },
      owners: ['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER'].map((role) => {
        const o = owners.find((x) => x.role === role);
        return { roleLabel: OWNER_ROLE_LABELS[role]!, person: o ? { id: o.id, name: o.display_name } : null };
      }),
    };
  }
  const type = kind === 'datasets' ? 'DATASET' : 'TOOL';
  const table = kind === 'datasets' ? 'datasets' : 'tools';
  const asset = (await sql<{ id: string; name: string }>`select id, name from ${sql.table(table)} where id = ${id}`.execute(q)).rows[0];
  if (!asset) return null;
  const linked = (await sql<{ use_case_id: string }>`select use_case_id from use_case_assets where asset_type = ${type} and asset_id = ${id}`.execute(q)).rows.map((r) => r.use_case_id);
  if (!vis.all && !linked.some((u) => canSeeUseCase(vis, u))) return null;
  const holders = (
    await sql<{ agent_id: string; agent: string; use_case_id: string; purpose: string; operation: string; allowed_fields: string[] | null; valid_until: Date; status: string }>`
      select p.agent_id, a.name as agent, a.use_case_id, p.purpose, p.operation, p.allowed_fields, p.valid_until, p.status
      from permissions p join agents a on a.id = p.agent_id where p.resource_type = ${type} and p.resource_id = ${id} order by a.name, p.id limit 100`.execute(q)
  ).rows.filter((h) => canSeeUseCase(vis, h.use_case_id));
  return {
    kind, id, name: asset.name, policyVersion,
    holders: holders.map((h) => ({ agent: { id: h.agent_id, name: h.agent }, purpose: h.purpose, operation: h.operation, fields: h.allowed_fields, validUntil: new Date(h.valid_until).toISOString(), status: h.status })),
  };
}
