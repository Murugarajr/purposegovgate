import { ENTITY_SECTIONS, isDocumentationOnly, stableStringify, type EntitySection, type GovernanceDoc } from '@pgg/core';
import { AGENT_TRANSITIONS, USE_CASE_TRANSITIONS, type Lifecycle } from './lifecycle';

export interface EntityChange {
  section: EntitySection;
  key: string;
  op: 'ADD' | 'CHANGE' | 'REMOVE';
  /** Changed field names (nested ones as `owners.business`, `scope.resource`). Empty for ADD and REMOVE. */
  fields: string[];
  old?: any;
  new?: any;
}
export interface PlanProblem {
  code: string;
  section?: string;
  key?: string;
  message: string;
}
export interface Downgrade {
  use_case_id: string;
  from: string;
  to: string;
}
export interface ConfigPlan {
  changes: EntityChange[];
  problems: PlanProblem[];
  downgrades: Downgrade[];
  /** Changes other than the tier field of a downgrade, plus a changed policy version. */
  otherChangeCount: number;
  policyVersionChanged: boolean;
  /** True when the document contains exactly one risk-tier downgrade and nothing else: it creates a proposal and applies nothing. */
  proposalOnly: boolean;
}

const RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
const eq = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

function changedFields(o: Record<string, any>, n: Record<string, any>): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(o), ...Object.keys(n)])) {
    const a = o[k];
    const b = n[k];
    if (eq(a, b)) continue;
    if (a && b && typeof a === 'object' && !Array.isArray(a) && typeof b === 'object' && !Array.isArray(b)) {
      for (const sub of new Set([...Object.keys(a), ...Object.keys(b)])) if (!eq(a[sub], b[sub])) out.push(`${k}.${sub}`);
    } else out.push(k);
  }
  return out;
}

/** The only fields a Permission may change. Its subject (agent, resource, creator) is immutable: replace it with a new Permission. */
const PERMISSION_MUTABLE = new Set(['resource_versions', 'purpose', 'operation', 'environment', 'allowed_fields', 'valid_from', 'valid_until', 'status']);
const USE_CASE_VERSIONED = new Set(['intended_purpose', 'risk_tier', 'deployment_environment']);

/**
 * Compares the stored governance state with a desired full document and reports what would change and what is not allowed. Pure and
 * deterministic. It is used twice: unlocked for the preview, and again after exclusive L1 for the authoritative diff.
 */
export function planConfig(current: GovernanceDoc, desired: GovernanceDoc): ConfigPlan {
  const changes: EntityChange[] = [];
  const problems: PlanProblem[] = [];
  const problem = (code: string, section: string, key: string, message: string) => problems.push({ code, section, key, message });

  for (const { section, key, deletable } of ENTITY_SECTIONS) {
    const cur = new Map((current[section] as any[]).map((e) => [e[key] as string, e]));
    const want = new Map((desired[section] as any[]).map((e) => [e[key] as string, e]));
    for (const [k, n] of want) {
      const o = cur.get(k);
      if (!o) {
        changes.push({ section, key: k, op: 'ADD', fields: [], new: n });
        if (section === 'use_cases' && n.version !== 1) problem('INVALID_NEW_VERSION', section, k, 'A new use case must have version 1.');
        if (section === 'policy_rules' && n.revision !== 1) problem('INVALID_RULE_REVISION', section, k, 'A new rule must have revision 1.');
        continue;
      }
      const { version: _ov, revision: _or, ...oRest } = o;
      const { version: _nv, revision: _nr, ...nRest } = n;
      void _ov; void _or; void _nv; void _nr;
      // Versions and revisions are never written by the client: a different value means the document was edited from an older state.
      if (section === 'use_cases' && o.version !== n.version) problem('STALE_USE_CASE', section, k, `Use case version is ${o.version}, the document says ${n.version}. Reload the current configuration.`);
      if (section === 'policy_rules' && o.revision !== n.revision) problem('STALE_RULE', section, k, `Rule revision is ${o.revision}, the document says ${n.revision}. Reload the current configuration.`);
      const keepVersion = section === 'agents' || section === 'models' || section === 'tools' || section === 'datasets';
      const fields = changedFields(keepVersion ? o : oRest, keepVersion ? n : nRest);
      if (!fields.length) continue;
      changes.push({ section, key: k, op: 'CHANGE', fields, old: o, new: n });
      if (section === 'agents' && fields.includes('status') && !AGENT_TRANSITIONS[o.status as Lifecycle].includes(n.status)) {
        problem('INVALID_LIFECYCLE_TRANSITION', section, k, `An agent cannot move from ${o.status} to ${n.status} through configuration. Suspend and resume use their own actions; RETIRED is final.`);
      }
      if (section === 'use_cases' && fields.includes('status') && !USE_CASE_TRANSITIONS[o.status as Lifecycle].includes(n.status)) {
        problem('INVALID_LIFECYCLE_TRANSITION', section, k, `A use case cannot move from ${o.status} to ${n.status}. RETIRED is final.`);
      }
      if (section === 'permissions') {
        const immutable = fields.filter((f) => !PERMISSION_MUTABLE.has(f));
        if (immutable.length) problem('IMMUTABLE_FIELD', section, k, `A Permission's ${immutable.join(', ')} cannot change. Revoke it and add a new Permission.`);
        if (fields.includes('status') && !(o.status === 'ACTIVE' && n.status === 'REVOKED')) {
          problem(o.status === 'REVOKED' ? 'REVOCATION_PERMANENT' : 'PERMISSION_STATUS_NOT_SETTABLE', section, k, o.status === 'REVOKED'
            ? 'A revoked Permission cannot be reinstated. Add a new Permission instead.'
            : `A Permission's status cannot be set from ${o.status} to ${n.status} here (only ACTIVE to REVOKED).`);
        }
      }
    }
    for (const [k, o] of cur) {
      if (want.has(k)) continue;
      changes.push({ section, key: k, op: 'REMOVE', fields: [], old: o });
      if (!deletable) {
        problem('REMOVAL_NOT_SUPPORTED', section, k, section === 'permissions'
          ? `Permission ${k} cannot be removed: it may have audit evidence. Set its status to REVOKED instead.`
          : `${section.replace(/_/g, ' ')} entry ${k} cannot be removed: it may have audit evidence. Retire it (set its status to RETIRED) instead.`);
      }
    }
  }

  // R7.6, R7.7: a change that would lower a CRITICAL tier is never applied here.
  const downgrades: Downgrade[] = [];
  let downgradeOnly = 0;
  for (const c of changes) {
    if (c.section !== 'use_cases' || c.op !== 'CHANGE' || !c.fields.includes('risk_tier')) continue;
    if (c.old.risk_tier === 'CRITICAL' && RANK[c.new.risk_tier]! < RANK.CRITICAL!) {
      downgrades.push({ use_case_id: c.key, from: c.old.risk_tier, to: c.new.risk_tier });
      if (c.fields.length === 1) downgradeOnly += 1;
    }
  }
  const policyVersionChanged = current.policy_version !== desired.policy_version;
  const otherChangeCount = changes.length - downgradeOnly + (policyVersionChanged ? 1 : 0);
  if (downgrades.length && (otherChangeCount > 0 || downgrades.length > 1)) {
    problems.push({
      code: 'MIXED_DOWNGRADE_SUBMISSION',
      message: `This document lowers a CRITICAL risk tier (${downgrades.map((d) => `${d.use_case_id}: ${d.from} to ${d.to}`).join('; ')}) together with ${downgrades.length > 1 ? 'another downgrade or ' : ''}other changes. A downgrade needs a Reviewer's approval and cannot take effect through this submission. Nothing was applied. Submit the downgrade by itself (one use case, no other change), then submit your other changes separately.`,
    });
  }

  // The Policy Version must change when enforcement content or a Permission changes (R30.7: documentation-only edits do not).
  const enforcementTouched = changes.some((c) => {
    if (c.section === 'policy_rules') return c.op !== 'CHANGE' || !isDocumentationOnly(ruleV(c.old), ruleV(c.new));
    if (c.section === 'permissions') return true; // any Permission change (R30.6)
    return false;
  });
  if (enforcementTouched && !policyVersionChanged) {
    problems.push({ code: 'POLICY_VERSION_UNCHANGED', message: 'A rule or Permission changed, so policy_version must change as well. Choose a new policy_version value.' });
  }
  if (!changes.length && !policyVersionChanged) problems.push({ code: 'NO_CHANGE', message: 'The document matches the current configuration. Nothing to apply.' });
  return { changes, problems, downgrades, otherChangeCount, policyVersionChanged, proposalOnly: downgrades.length === 1 && otherChangeCount === 0 && problems.length === 0 };
}

/** Doc-shaped rule to the engine's rule version (exported for the apply step and tests). */
export function ruleV(r: any) {
  return {
    ruleId: r.rule_id as string, revision: r.revision as number,
    scope: { agent: r.scope.agent, useCase: r.scope.use_case, purpose: r.scope.purpose, resource: r.scope.resource, operation: r.scope.operation, environment: r.scope.environment },
    enforcement: r.enforcement, documentation: r.documentation as string,
  };
}
export function permissionV(p: any) {
  return {
    id: p.id as string, agentId: p.agent_id as string, resourceId: p.resource_id as string, operation: p.operation as string, environment: p.environment as string,
    purpose: p.purpose as string, resourceVersions: p.resource_versions as string[], allowedFields: (p.allowed_fields ?? null) as string[] | null,
    validFrom: p.valid_from as string, validUntil: p.valid_until as string, status: p.status as string,
  };
}
export { USE_CASE_VERSIONED };
