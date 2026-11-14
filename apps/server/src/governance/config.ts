import { GovernanceDocSchema, canonicalizeGovernanceDoc, stableStringify, type GovernanceDoc } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { OWNER_ROLE_LABEL, type OwnerRole } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';
import { serverNow } from '../time';
import { permissionV, planConfig, ruleV, USE_CASE_VERSIONED, type ConfigPlan, type EntityChange } from './config-plan';
import { GovernanceError, hasRole, runGovernance, type GovDeps, type GovResult } from './common';
import { exportGovernanceDoc, latestConfigVersion, recordConfigVersion, reservedRuleProblems } from './config-state';
import { applyAgentLifecycle, type Lifecycle } from './lifecycle';
import { changeOwnersTx } from './owners';
import { applyPolicyChanges, type PolicyChange } from './policy-changes';
import { createDowngradeProposal } from './risk-proposals';

const issuesOf = (e: { issues: { path: PropertyKey[]; message: string }[] }) => e.issues.slice(0, 50).map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }));

/** Validates the submitted document against the strict governance schema. No lock is needed. */
export function parseGovernanceDocument(raw: unknown): { ok: true; doc: GovernanceDoc } | { ok: false; issues: { path: string; message: string }[] } {
  const r = GovernanceDocSchema.safeParse(raw);
  if (!r.success) return { ok: false, issues: issuesOf(r.error) };
  return { ok: true, doc: canonicalizeGovernanceDoc(r.data as GovernanceDoc) };
}

export interface ConfigPreview {
  base_config_version: number;
  /** Preview only. The authoritative diff is recomputed after the exclusive governance lock is taken. */
  authoritative: false;
  changes: { section: string; key: string; op: string; fields: string[] }[];
  problems: { code: string; section?: string; key?: string; message: string }[];
  downgrade_proposal_only: boolean;
  /** Use cases whose Risk Tier this document changes, so the editor can show the tier guidance and consequences (R7.3) before anything is saved. */
  tier_changes: { use_case_id: string; from: string; to: string }[];
}
export const summarizePlan = (plan: ConfigPlan) => plan.changes.map((c) => ({ section: c.section, key: c.key, op: c.op, fields: c.fields }));

export async function previewConfig(db: Db, raw: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const parsed = parseGovernanceDocument(raw);
  if (!parsed.ok) return { status: 422, body: { error: 'CONFIG_INVALID', issues: parsed.issues } };
  const plan = planConfig(await exportGovernanceDoc(db), parsed.doc);
  plan.problems.push(...(await reservedRuleProblems(db, plan.changes.filter((c) => c.section === 'policy_rules' && c.op === 'ADD').map((c) => c.key))));
  const body: ConfigPreview = {
    base_config_version: await latestConfigVersion(db), authoritative: false, changes: summarizePlan(plan), problems: plan.problems, downgrade_proposal_only: plan.proposalOnly,
    tier_changes: plan.changes.filter((c) => c.section === 'use_cases' && c.op === 'CHANGE' && c.fields.includes('risk_tier')).map((c) => ({ use_case_id: c.key, from: c.old.risk_tier, to: c.new.risk_tier })),
  };
  return { status: 200, body: body as unknown as Record<string, unknown> };
}

// ---------------------------------------------------------------------------------------------------------------------
// config/apply
// ---------------------------------------------------------------------------------------------------------------------
const OWNER_KEYS: [keyof GovernanceDoc['use_cases'][number]['owners'], OwnerRole][] = [
  ['business', 'BUSINESS_OWNER'], ['data', 'DATA_OWNER'], ['security', 'SECURITY_OWNER'], ['legal', 'LEGAL_OWNER'],
];

function truncate(v: unknown): unknown {
  const s = typeof v === 'string' ? v : stableStringify(v);
  return s.length > 200 ? `${s.slice(0, 200)}...` : v;
}

/** Rows for the plain columns of an entity. Jsonb values are written as JSON text (see db/types.ts). */
const columns: Record<string, (e: any) => Record<string, unknown>> = {
  vendors: (e) => ({ name: e.name, description: e.description, owner_account_id: e.owner, status: e.status }),
  models: (e) => ({ name: e.name, version: e.version, vendor_id: e.vendor_id, owner_account_id: e.owner, description: e.description, status: e.status }),
  datasets: (e) => ({
    name: e.name, version: e.version, owner_account_id: e.owner, classification: e.classification, description: e.description, source_system: e.source_system,
    approved_purposes: JSON.stringify(e.approved_purposes), status: e.status, fields: JSON.stringify(e.fields),
  }),
  tools: (e) => ({
    name: e.name, provider_vendor_id: e.provider_vendor_id, operation: e.operation, risk_level: e.risk_level, owner_account_id: e.owner, description: e.description, version: e.version, status: e.status,
  }),
  agents: (e) => ({
    name: e.name, version: e.version, description: e.description, environment: e.environment, approved_purpose: e.approved_purpose, use_case_id: e.use_case_id, owner_account_id: e.owner, status: e.status,
  }),
  permissions: (e) => ({
    resource_versions: e.resource_versions, purpose: e.purpose, operation: e.operation, environment: e.environment, allowed_fields: e.allowed_fields,
    valid_from: e.valid_from, valid_until: e.valid_until, status: e.status,
  }),
  policy_rules: (e) => ({
    scope_agent: e.scope.agent, scope_use_case: e.scope.use_case, scope_purpose: e.scope.purpose, scope_resource: e.scope.resource, scope_operation: e.scope.operation,
    scope_environment: e.scope.environment, enforcement: JSON.stringify(e.enforcement), documentation: e.documentation,
  }),
};
const keyColumn = (section: string) => (section === 'policy_rules' ? 'rule_id' : 'id');

async function requireAccounts(trx: Trx, doc: GovernanceDoc): Promise<void> {
  const need = new Map<string, string | null>(); // account id -> required role label, or null for "any active account"
  for (const s of ['vendors', 'models', 'agents', 'datasets', 'tools'] as const) for (const e of doc[s] as { owner: string }[]) if (!need.has(e.owner)) need.set(e.owner, null);
  for (const p of doc.permissions) if (!need.has(p.created_by)) need.set(p.created_by, null);
  const ids = [...need.keys()];
  const rows = ids.length ? await trx.selectFrom('accounts').select(['id', 'active', 'roles']).where('id', 'in', ids).execute() : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const bad: string[] = [];
  for (const id of ids) if (!byId.get(id)?.active) bad.push(`account ${id} is unknown or inactive`);
  for (const u of doc.use_cases) {
    for (const [k, role] of OWNER_KEYS) {
      const id = u.owners[k];
      if (id === null) continue;
      const a = byId.get(id) ?? (await trx.selectFrom('accounts').select(['id', 'active', 'roles']).where('id', '=', id).executeTakeFirst());
      if (!a || !a.active || !a.roles.includes(OWNER_ROLE_LABEL[role])) bad.push(`use case ${u.id}: the ${OWNER_ROLE_LABEL[role]} must be an active individual user holding that role (${id})`);
    }
  }
  if (bad.length) throw new GovernanceError(422, 'CONFIG_REFERENCE_INVALID', { problems: bad.slice(0, 50).map((message) => ({ code: 'INVALID_REFERENCE', message })), explanation: 'The document refers to accounts that cannot be used. Nothing was applied.' });
}

export interface ConfigApplyBody {
  base_config_version: number;
  reason: string;
  document: unknown;
}

export function applyConfig(deps: GovDeps, actor: Actor, body: ConfigApplyBody): Promise<GovResult> {
  const parsed = parseGovernanceDocument(body.document);
  if (!parsed.ok) return Promise.resolve({ status: 422, body: { error: 'CONFIG_INVALID', issues: parsed.issues, explanation: 'The document does not match the governance schema. Nothing was applied.' } });
  const desired = parsed.doc;
  return runGovernance(deps, actor, { resourceType: 'CONFIGURATION', resourceId: 'governance' }, async (trx, who) => {
    if (!hasRole(who, 'Administrator')) {
      throw new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'Only an Administrator can apply configuration.' }, { action: 'CONFIG_APPLY_REJECTED', resourceType: 'CONFIGURATION', resourceId: 'governance' });
    }
    const base = await latestConfigVersion(trx);
    if (body.base_config_version !== base) {
      throw new GovernanceError(409, 'CONFIG_BASE_STALE', {
        current_config_version: base,
        explanation: `The governance configuration changed since you loaded it (you edited version ${body.base_config_version}; it is now ${base}). Nothing was applied. Reload it and apply your edit again.`,
      }, { action: 'CONFIG_APPLY_REJECTED', resourceType: 'CONFIGURATION', resourceId: 'governance', payload: { base: body.base_config_version, current: base } });
    }
    // The authoritative diff: computed now, under exclusive L1, from the state no other mutation can change.
    const current = await exportGovernanceDoc(trx);
    const plan = planConfig(current, desired);
    // Reserved rule IDs are read from durable history, never from the current rules, and BEFORE any write, so a reuse rejects the whole document.
    plan.problems.push(...(await reservedRuleProblems(trx, plan.changes.filter((c) => c.section === 'policy_rules' && c.op === 'ADD').map((c) => c.key))));
    if (plan.problems.length) {
      const stale = plan.problems.some((p) => p.code.startsWith('STALE_') || p.code === 'MIXED_DOWNGRADE_SUBMISSION' || p.code === 'NO_CHANGE');
      throw new GovernanceError(stale ? 409 : 422, 'CONFIG_REJECTED', { problems: plan.problems, explanation: 'Nothing was applied. No part of the document took effect.' },
        { action: 'CONFIG_APPLY_REJECTED', resourceType: 'CONFIGURATION', resourceId: 'governance', payload: { problems: plan.problems.map((p) => p.code) } });
    }
    await requireAccounts(trx, desired);
    const now = await serverNow(trx, deps.clock);
    if (plan.proposalOnly) {
      const d = plan.downgrades[0]!;
      const c = plan.changes.find((x) => x.section === 'use_cases' && x.key === d.use_case_id)!;
      const proposal = await createDowngradeProposal(trx, who, { current: c.old, desired: c.new, reason: body.reason, now });
      return { status: 200, body: { applied: false, risk_tier_proposal_id: proposal.id, proposed_change_digest: proposal.digestHex, base_revision: proposal.baseRevision, expires_at: proposal.expiresAt.toISOString(), explanation: 'The tier was NOT lowered. A Reviewer other than you must approve this proposal.' } };
    }
    const newVersion = base + 1;
    const policyChanges: PolicyChange[] = [];
    let denied = 0, blocked = 0, expired = 0;
    const bySection = (s: string) => plan.changes.filter((c) => c.section === s);
    const audit = (c: EntityChange, extra: Record<string, unknown> = {}) => {
      const fieldsDetail = Object.fromEntries(c.fields.filter((f) => !f.startsWith('owners.') && f !== 'fields').map((f) => [f, { previous: truncate(f.includes('.') ? f.split('.').reduce((a: any, k) => a?.[k], c.old) : c.old?.[f]), new: truncate(f.includes('.') ? f.split('.').reduce((a: any, k) => a?.[k], c.new) : c.new?.[f]) }]));
      return insertAudit(trx, { actorId: who.id, actorType: 'USER', action: `CONFIG_ENTITY_${c.op === 'ADD' ? 'ADDED' : c.op === 'CHANGE' ? 'CHANGED' : 'REMOVED'}`, resourceType: c.section.toUpperCase(), resourceId: c.key, payload: { config_version: newVersion, reason: body.reason, fields: c.fields, ...(c.op === 'CHANGE' ? { changes: fieldsDetail } : {}), ...(c.op === 'REMOVE' ? { previous_record: c.old } : {}), ...extra } });
    };
    const write = async (c: EntityChange) => {
      const table = c.section;
      if (c.op === 'ADD') {
        const extra = table === 'permissions' ? { agent_id: c.new.agent_id, resource_type: c.new.resource_type, resource_id: c.new.resource_id, created_by: c.new.created_by } : table === 'policy_rules' ? { revision: 1 } : {};
        await (trx as any).insertInto(table).values({ [keyColumn(table)]: c.key, ...columns[table]!(c.new), ...extra }).execute();
      }
      else if (c.op === 'CHANGE') await (trx as any).updateTable(table).set(columns[table]!(c.new)).where(keyColumn(table), '=', c.key).execute();
    };

    // 1. registry entities that other entities refer to
    for (const c of bySection('vendors')) { await write(c); await audit(c); }

    // 2. use cases: plain fields, owners, lifecycle and links, with ONE version increment per use case (R5.6)
    const linkDiff = diffLinks(current, desired);
    for (const c of bySection('use_cases')) {
      if (c.op === 'ADD') {
        const e = c.new;
        await trx.insertInto('use_cases').values({ id: e.id, name: e.name, description: e.description, intended_purpose: e.intended_purpose, risk_tier: e.risk_tier, deployment_environment: e.deployment_environment, status: e.status, version: 1 }).execute();
        for (const [k, role] of OWNER_KEYS) if (e.owners[k]) await trx.insertInto('use_case_owners').values({ use_case_id: e.id, role, account_id: e.owners[k] }).execute();
        await audit(c);
        continue;
      }
      const n = c.new;
      const ownersChanged = c.fields.some((f) => f.startsWith('owners.'));
      const statusChanged = c.fields.includes('status');
      const bump = c.fields.some((f) => USE_CASE_VERSIONED.has(f)) || linkDiff.changedUseCases.has(c.key);
      const plain = { name: n.name, description: n.description, intended_purpose: n.intended_purpose, risk_tier: n.risk_tier, deployment_environment: n.deployment_environment };
      if (ownersChanged || statusChanged) {
        await trx.updateTable('use_cases').set(plain).where('id', '=', c.key).execute();
        const assignments = OWNER_KEYS.filter(([k]) => c.fields.includes(`owners.${k}`)).map(([k, role]) => ({ role, account_id: n.owners[k] as string | null }));
        const r = await changeOwnersTx(trx, who, c.key, assignments, statusChanged ? (n.status as Lifecycle) : undefined, body.reason, deps.clock);
        denied += r.denied; expired += r.expired;
      } else if (bump) {
        await trx.updateTable('use_cases').set({ ...plain, version: c.old.version + 1 }).where('id', '=', c.key).execute();
      } else {
        await trx.updateTable('use_cases').set(plain).where('id', '=', c.key).execute();
      }
      await audit(c, { version_before: c.old.version });
    }

    // 3. agents: plain fields, then lifecycle through the shared helper (closes open requests when leaving ACTIVE)
    for (const c of bySection('agents')) {
      if (c.op === 'ADD') { await write(c); await audit(c); continue; }
      const { status, ...rest } = columns.agents!(c.new) as { status: Lifecycle } & Record<string, unknown>;
      await trx.updateTable('agents').set(rest as never).where('id', '=', c.key).execute();
      if (c.fields.includes('status')) {
        const agent = await trx.selectFrom('agents').selectAll().where('id', '=', c.key).executeTakeFirstOrThrow();
        const closed = await applyAgentLifecycle(trx, who, { ...agent, status: c.old.status }, status, body.reason, deps.clock);
        denied += closed?.denied.length ?? 0; expired += closed?.expired.length ?? 0;
      }
      await audit(c);
    }

    // 4. other registry entities
    for (const s of ['models', 'datasets', 'tools'] as const) for (const c of bySection(s)) { await write(c); await audit(c); }

    await writeLinks(trx, linkDiff); // after every use case and registry entity exists

    // 5. Permissions
    for (const c of bySection('permissions')) {
      await write(c);
      await audit(c);
      if (c.op === 'CHANGE') policyChanges.push({ kind: 'PERMISSION', id: c.key, agentId: c.old.agent_id, old: permissionV(c.old), new: permissionV(c.new) });
    }

    // 6. policy rules: enforcement changes bump the revision; documentation-only edits change nothing but the text (R30.7)
    for (const c of bySection('policy_rules')) {
      if (c.op === 'REMOVE') {
        await trx.deleteFrom('policy_rules').where('rule_id', '=', c.key).execute();
        policyChanges.push({ kind: 'RULE', id: c.key, old: ruleV(c.old), new: null });
        await audit(c);
        continue;
      }
      if (c.op === 'ADD') {
        await write(c);
        policyChanges.push({ kind: 'RULE', id: c.key, old: null, new: ruleV(c.new) });
        await audit(c);
        continue;
      }
      const docOnly = c.fields.every((f) => f === 'documentation');
      const nextRevision = docOnly ? c.old.revision : c.old.revision + 1;
      await trx.updateTable('policy_rules').set({ ...columns.policy_rules!(c.new), revision: nextRevision } as never).where('rule_id', '=', c.key).execute();
      policyChanges.push({ kind: 'RULE', id: c.key, old: ruleV(c.old), new: ruleV({ ...c.new, revision: nextRevision }) });
      if (docOnly) await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'RULE_DOCUMENTATION_EDITED', resourceType: 'POLICY_RULE', resourceId: c.key, payload: { config_version: newVersion, revision: c.old.revision, reason: body.reason } });
      else await audit(c, { revision_before: c.old.revision, revision_after: nextRevision });
    }
    if (plan.policyVersionChanged) await trx.insertInto('policy_versions').values({ version: desired.policy_version, created_by: who.username }).execute();

    // 7. Rule Applicability against every open request, in this same transaction (R30.3 to R30.8, R12.16)
    const pc = await applyPolicyChanges(trx, who, policyChanges, { configVersion: newVersion, reason: body.reason }, deps.clock);
    denied += pc.denied.length; blocked += pc.newlyBlocked.length + pc.stillBlocked.length; expired += pc.expired.length;

    const recorded = await recordConfigVersion(trx, who);
    if (recorded !== newVersion) throw new Error('configuration version moved while locked');
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'CONFIG_APPLIED', resourceType: 'CONFIGURATION', resourceId: 'governance', policyVersion: desired.policy_version,
      payload: { from_version: base, to_version: newVersion, reason: body.reason, changes: plan.changes.length, denied, blocked, expired, applied_at: now.toISOString() },
    });
    return { status: 200, body: { applied: true, config_version: newVersion, changes: summarizePlan(plan), denied_requests: denied, blocked_requests: blocked, expired_requests: expired } };
  });
}

interface LinkDiff {
  add: [string, string, string][];
  remove: [string, string, string][];
  changedUseCases: Set<string>;
}
/** Link rows (use case to model, dataset or tool) follow the document. Integration links are not part of the document and are kept. */
function diffLinks(current: GovernanceDoc, desired: GovernanceDoc): LinkDiff {
  const set = (d: GovernanceDoc) => {
    const out = new Set<string>();
    for (const [type, rows] of [['MODEL', d.models], ['DATASET', d.datasets], ['TOOL', d.tools]] as const) for (const r of rows as { id: string; use_case_ids: string[] }[]) for (const u of r.use_case_ids) out.add(`${u}|${type}|${r.id}`);
    return out;
  };
  const a = set(current);
  const b = set(desired);
  const parse = (k: string) => k.split('|') as [string, string, string];
  const add = [...b].filter((k) => !a.has(k)).map(parse);
  const remove = [...a].filter((k) => !b.has(k)).map(parse);
  return { add, remove, changedUseCases: new Set([...add, ...remove].map(([u]) => u)) };
}
async function writeLinks(trx: Trx, d: LinkDiff): Promise<void> {
  for (const [uc, type, id] of d.add) await trx.insertInto('use_case_assets').values({ use_case_id: uc, asset_type: type, asset_id: id }).execute();
  for (const [uc, type, id] of d.remove) await trx.deleteFrom('use_case_assets').where('use_case_id', '=', uc).where('asset_type', '=', type).where('asset_id', '=', id).execute();
}
