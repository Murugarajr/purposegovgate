import { canonicalizeGovernanceDoc, findForbiddenInDocument, governanceDocText, sha256Hex, type GovernanceDoc } from '@pgg/core';
import { sql } from 'kysely';
import type { Actor } from '../approvals/approvals';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';

type Q = Trx | Db;
const iso = (d: Date | string) => new Date(d).toISOString();

/** The current governance state as a canonical document. Reads only; the caller decides whether it holds a lock. */
export async function exportGovernanceDoc(q: Q): Promise<GovernanceDoc> {
  const t = q as Trx;
  const links = await t.selectFrom('use_case_assets').select(['use_case_id', 'asset_type', 'asset_id']).execute();
  const linked = (type: string, id: string) => links.filter((l) => l.asset_type === type && l.asset_id === id).map((l) => l.use_case_id);
  const owners = await t.selectFrom('use_case_owners').select(['use_case_id', 'role', 'account_id']).execute();
  const ownerOf = (uc: string, role: string) => owners.find((o) => o.use_case_id === uc && o.role === role)?.account_id ?? null;
  const pv = await sql<{ version: string }>`select version from policy_versions order by created_at desc, version desc limit 1`.execute(t);
  const doc = {
    schema_version: 1 as const,
    policy_version: pv.rows[0]?.version ?? '(none)',
    vendors: (await t.selectFrom('vendors').selectAll().execute()).map((v) => ({ id: v.id, name: v.name, description: v.description, owner: v.owner_account_id, status: v.status })),
    models: (await t.selectFrom('models').selectAll().execute()).map((m) => ({
      id: m.id, name: m.name, version: m.version, vendor_id: m.vendor_id, owner: m.owner_account_id, description: m.description, status: m.status, use_case_ids: linked('MODEL', m.id),
    })),
    use_cases: (await t.selectFrom('use_cases').selectAll().execute()).map((u) => ({
      id: u.id, name: u.name, description: u.description, intended_purpose: u.intended_purpose, risk_tier: u.risk_tier, deployment_environment: u.deployment_environment,
      status: u.status, version: u.version,
      owners: { business: ownerOf(u.id, 'BUSINESS_OWNER'), data: ownerOf(u.id, 'DATA_OWNER'), security: ownerOf(u.id, 'SECURITY_OWNER'), legal: ownerOf(u.id, 'LEGAL_OWNER') },
    })),
    agents: (await t.selectFrom('agents').selectAll().execute()).map((a) => ({
      id: a.id, name: a.name, version: a.version, description: a.description, environment: a.environment, approved_purpose: a.approved_purpose, use_case_id: a.use_case_id, owner: a.owner_account_id, status: a.status,
    })),
    datasets: (await t.selectFrom('datasets').selectAll().execute()).map((d) => ({
      id: d.id, name: d.name, version: d.version, owner: d.owner_account_id, classification: d.classification, description: d.description, source_system: d.source_system,
      approved_purposes: d.approved_purposes as string[], status: d.status, fields: d.fields as { name: string; classification: string }[], use_case_ids: linked('DATASET', d.id),
    })),
    tools: (await t.selectFrom('tools').selectAll().execute()).map((x) => ({
      id: x.id, name: x.name, provider_vendor_id: x.provider_vendor_id, operation: x.operation, risk_level: x.risk_level, owner: x.owner_account_id, description: x.description,
      version: x.version, status: x.status, use_case_ids: linked('TOOL', x.id),
    })),
    permissions: (await t.selectFrom('permissions').selectAll().execute()).map((p) => ({
      id: p.id, agent_id: p.agent_id, resource_type: p.resource_type, resource_id: p.resource_id, resource_versions: p.resource_versions, purpose: p.purpose, operation: p.operation,
      environment: p.environment, allowed_fields: p.allowed_fields, valid_from: iso(p.valid_from), valid_until: iso(p.valid_until), created_by: p.created_by, status: p.status,
    })),
    policy_rules: (await t.selectFrom('policy_rules').selectAll().execute()).map((r) => ({
      rule_id: r.rule_id, revision: r.revision,
      scope: { agent: r.scope_agent, use_case: r.scope_use_case, purpose: r.scope_purpose, resource: r.scope_resource, operation: r.scope_operation, environment: r.scope_environment },
      enforcement: r.enforcement, documentation: r.documentation,
    })),
  };
  return canonicalizeGovernanceDoc(doc as unknown as GovernanceDoc);
}

export async function latestConfigVersion(q: Q): Promise<number> {
  const r = await (q as Trx).selectFrom('config_versions').select('version').orderBy('version', 'desc').limit(1).executeTakeFirst();
  return r?.version ?? 0;
}

/**
 * Records a new configuration version holding the governance state AFTER a mutation, so the expected-base check of `config/apply`
 * covers every intervening change, not only earlier applies. The document is the governance document only: the strict schema has
 * no field for secrets or transport metadata, and a scan refuses to store one if that were ever to change. Requires exclusive L1.
 */
export async function recordConfigVersion(trx: Trx, who: Actor): Promise<number> {
  const doc = await exportGovernanceDoc(trx);
  const forbidden = findForbiddenInDocument(doc);
  if (forbidden.length) throw new Error(`refusing to store a configuration document with forbidden fields: ${forbidden.join(', ')}`);
  const version = (await latestConfigVersion(trx)) + 1;
  await trx.insertInto('config_versions').values({
    version, document_sha256: sha256Hex(governanceDocText(doc)), applied_by: who.username, document: JSON.stringify(doc), document_absent_reason: null,
  }).execute();
  return version;
}

