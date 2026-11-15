import type { RuleScope } from './policy/types';

/**
 * Rule Applicability (R30.3 to R30.8), design section 4.5.1. Pure: no I/O, no clock. It decides only whether ONE governance change
 * is an Applicable Policy Change for ONE open request. It never decides anything about infrastructure: a database error is not
 * an applicability result and must propagate to the caller, which rolls back (it must never be turned into UNDETERMINED or DENY).
 */
export type Applicability = 'APPLICABLE' | 'UNRELATED' | 'UNDETERMINED';

export interface RuleVersion {
  ruleId: string;
  revision: number;
  scope: RuleScope;
  /** Enforcement content as stored (effect, approver role). Compared structurally. */
  enforcement: unknown;
  documentation: string;
}
export interface PermissionVersion {
  id: string;
  agentId: string;
  resourceId: string;
  operation: string;
  environment: string;
  purpose: string;
  resourceVersions: string[];
  allowedFields: string[] | null;
  validFrom: string;
  validUntil: string;
  status: string;
}
/** What the open request's immutable record says. Both values come from stored columns and are validated, never trusted. */
export interface OpenRequestContext {
  /** `action_requests.scope_values` */
  scopeValues: unknown;
  /** The Applicable Rule Set recorded with the Approval (or, for a pending task, with the initial Decision). */
  applicableRuleSet: unknown;
}
export interface ApplicabilityResult {
  result: Applicability;
  /** Stable machine-readable reasons, for findings and tests. */
  reasons: string[];
}

const SCOPE_KEYS = ['agent', 'useCase', 'purpose', 'resource', 'operation', 'environment'] as const;
const PARTIAL = /[*?[\]{}|,]/;

/** Deterministic JSON with sorted keys, so structurally equal values compare equal. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

function readScopeValues(x: unknown): RuleScope | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  for (const k of SCOPE_KEYS) if (typeof o[k] !== 'string' || (o[k] as string).length === 0) return null;
  return o as unknown as RuleScope;
}
function readRuleIds(x: unknown): Set<string> | null {
  if (!Array.isArray(x)) return null;
  const ids = new Set<string>();
  for (const e of x) {
    if (typeof e === 'string') ids.add(e);
    else if (e && typeof e === 'object' && typeof (e as { ruleId?: unknown }).ruleId === 'string') ids.add((e as { ruleId: string }).ruleId);
    else return null;
  }
  return ids;
}
function ruleReadable(r: RuleVersion | null): boolean {
  if (r === null) return true;
  if (!r || typeof r.ruleId !== 'string' || r.ruleId === '' || !r.scope || typeof r.scope !== 'object') return false;
  for (const k of SCOPE_KEYS) {
    const v = (r.scope as unknown as Record<string, unknown>)[k];
    if (typeof v !== 'string' || v === '' || (v !== '*' && PARTIAL.test(v))) return false;
  }
  return true;
}
/** R30.1: a scope field matches when it is the whole-field wildcard or the exact identifier. */
export const scopeMatches = (rule: RuleScope, req: RuleScope): boolean => SCOPE_KEYS.every((k) => rule[k] === '*' || rule[k] === req[k]);

/** The two versions differ only in documentation text (R30.7): same scope and same enforcement content. */
export const isDocumentationOnly = (o: RuleVersion, n: RuleVersion): boolean =>
  stableStringify(o.scope) === stableStringify(n.scope) && stableStringify(o.enforcement) === stableStringify(n.enforcement);

/**
 * R30.3 to R30.8 for one rule change. `o` is the previous version (null when the rule was added) and `n` the new one (null when it
 * was removed). Documentation-only edits are UNRELATED (R30.7); the caller records the audit event and does not increment any revision.
 */
export function ruleApplicability(o: RuleVersion | null, n: RuleVersion | null, ctx: OpenRequestContext): ApplicabilityResult {
  const reasons: string[] = [];
  if (o === null && n === null) return { result: 'UNRELATED', reasons: ['NO_CHANGE'] };
  const scope = readScopeValues(ctx.scopeValues);
  const inSet = readRuleIds(ctx.applicableRuleSet);
  if (!scope) reasons.push('REQUEST_SCOPE_UNREADABLE');
  if (!inSet) reasons.push('APPLICABLE_RULE_SET_UNREADABLE');
  if (!ruleReadable(o) || !ruleReadable(n)) reasons.push('RULE_UNREADABLE');
  if (reasons.length) return { result: 'UNDETERMINED', reasons };

  const id = (n ?? o)!.ruleId;
  if (o && n && isDocumentationOnly(o, n)) return { result: 'UNRELATED', reasons: ['DOCUMENTATION_ONLY'] };
  const prevMatches = o !== null && scopeMatches(o.scope, scope!);
  const newMatches = n !== null && scopeMatches(n.scope, scope!);
  const governed = inSet!.has(id);

  if (n === null) {
    // R30.5: removal of a rule in the Approval's Applicable Rule Set. R30.3: the previous version applied.
    if (governed) return { result: 'APPLICABLE', reasons: ['REMOVED_RULE_IN_APPLICABLE_SET'] };
    if (prevMatches) return { result: 'APPLICABLE', reasons: ['REMOVED_RULE_PREVIOUSLY_MATCHED'] };
    return { result: 'UNRELATED', reasons: ['REMOVED_RULE_DID_NOT_APPLY'] };
  }
  if (o === null) {
    // R30.4: a newly added rule that applies, although its ID is not in the Approval's set.
    return newMatches ? { result: 'APPLICABLE', reasons: ['ADDED_RULE_MATCHES'] } : { result: 'UNRELATED', reasons: ['ADDED_RULE_DOES_NOT_MATCH'] };
  }
  // Changed enforcement content or scope (R30.3, R30.4, R30.5).
  if (governed) return { result: 'APPLICABLE', reasons: ['CHANGED_RULE_IN_APPLICABLE_SET'] };
  if (newMatches) return { result: 'APPLICABLE', reasons: ['CHANGED_RULE_NOW_MATCHES'] };
  if (prevMatches) return { result: 'APPLICABLE', reasons: ['CHANGED_RULE_PREVIOUSLY_MATCHED'] }; // narrowed away: interpretation in design 4.5.1
  return { result: 'UNRELATED', reasons: ['CHANGED_RULE_DOES_NOT_TOUCH_REQUEST'] };
}

const permMatches = (p: PermissionVersion, s: RuleScope): boolean =>
  p.agentId === s.agent && p.resourceId === s.resource && p.operation === s.operation && p.environment === s.environment && p.purpose === s.purpose;
const permUnreadable = (p: PermissionVersion | null): boolean =>
  p !== null && (typeof p?.id !== 'string' || typeof p.agentId !== 'string' || typeof p.resourceId !== 'string' || typeof p.status !== 'string');

/**
 * R30.6: a Permission that authorizes the request is changed, revoked or replaced. A newly added Permission only grants, so it is
 * UNRELATED. Matching uses agent, resource, operation, environment and purpose from the request's immutable scope values.
 */
export function permissionApplicability(o: PermissionVersion | null, n: PermissionVersion | null, ctx: OpenRequestContext): ApplicabilityResult {
  if (o === null && n === null) return { result: 'UNRELATED', reasons: ['NO_CHANGE'] };
  const scope = readScopeValues(ctx.scopeValues);
  const reasons: string[] = [];
  if (!scope) reasons.push('REQUEST_SCOPE_UNREADABLE');
  if (permUnreadable(o) || permUnreadable(n)) reasons.push('PERMISSION_UNREADABLE');
  if (reasons.length) return { result: 'UNDETERMINED', reasons };
  if (o === null) return { result: 'UNRELATED', reasons: ['PERMISSION_ADDED'] };
  if (n !== null && stableStringify(o) === stableStringify(n)) return { result: 'UNRELATED', reasons: ['NO_CHANGE'] };
  const hit = permMatches(o, scope!) || (n !== null && permMatches(n, scope!));
  return hit ? { result: 'APPLICABLE', reasons: [n === null ? 'PERMISSION_REMOVED' : n.status === 'REVOKED' && o.status !== 'REVOKED' ? 'PERMISSION_REVOKED' : 'PERMISSION_CHANGED'] } : { result: 'UNRELATED', reasons: ['PERMISSION_DOES_NOT_AUTHORIZE_REQUEST'] };
}

/** Combines per-change results for one request: any APPLICABLE wins (R30.13), then any UNDETERMINED (R30.8), else UNRELATED. */
export function combineApplicability(results: Applicability[]): Applicability {
  if (results.includes('APPLICABLE')) return 'APPLICABLE';
  if (results.includes('UNDETERMINED')) return 'UNDETERMINED';
  return 'UNRELATED';
}
/** True when a request's stored Rule Scope values can be read, the precondition for evaluating Rule Applicability safely (R30.8, R33.4). */
export const isRuleScopeReadable = (x: unknown): boolean => readScopeValues(x) !== null;
