import { describe, expect, it } from 'vitest';
import { combineApplicability, permissionApplicability, ruleApplicability, type PermissionVersion, type RuleVersion } from '../src/applicability';

// Each test names the criterion it maps to (R30.3 to R30.8). Together they pin the algorithm in design section 4.5.1.
const SCOPE = { agent: 'agent-1', useCase: 'uc-1', purpose: 'refund', resource: 'tool-1', operation: 'FINANCIAL', environment: 'DEV' };
const ctx = (ids: string[] = []) => ({ scopeValues: SCOPE, applicableRuleSet: ids.map((ruleId) => ({ ruleId, revision: 1 })) });
const rule = (over: Omit<Partial<RuleVersion>, 'scope'> & { scope?: Partial<RuleVersion['scope']> } = {}): RuleVersion => ({
  ruleId: 'R1', revision: 1, enforcement: { effect: 'REQUIRE_APPROVAL' }, documentation: 'doc',
  ...over,
  scope: { agent: '*', useCase: '*', purpose: '*', resource: 'tool-1', operation: '*', environment: '*', ...(over.scope ?? {}) },
});
const perm = (over: Partial<PermissionVersion> = {}): PermissionVersion => ({
  id: 'P1', agentId: 'agent-1', resourceId: 'tool-1', operation: 'FINANCIAL', environment: 'DEV', purpose: 'refund',
  resourceVersions: ['1'], allowedFields: null, validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2027-01-01T00:00:00.000Z', status: 'ACTIVE', ...over,
});

describe('R30.3: the new and the previous version are both evaluated', () => {
  it('a change whose previous version applied but whose new version does not is still APPLICABLE (narrowed away)', () => {
    const r = ruleApplicability(rule(), rule({ revision: 2, scope: { resource: 'other-tool' } }), ctx());
    expect(r).toEqual({ result: 'APPLICABLE', reasons: ['CHANGED_RULE_PREVIOUSLY_MATCHED'] });
  });
  it('a change whose new version applies but whose previous version did not is APPLICABLE (widened)', () => {
    expect(ruleApplicability(rule({ scope: { resource: 'other-tool' } }), rule({ revision: 2 }), ctx()).result).toBe('APPLICABLE');
  });
  it('a removed rule that applied is APPLICABLE even if it was never recorded in the approval', () => {
    expect(ruleApplicability(rule(), null, ctx()).reasons).toEqual(['REMOVED_RULE_PREVIOUSLY_MATCHED']);
  });
});
describe('R30.4: a newly added rule, or a scope change, that applies', () => {
  it('an added rule whose scope matches is APPLICABLE although its ID is not in the Applicable Rule Set', () => {
    expect(ruleApplicability(null, rule({ ruleId: 'NEW' }), ctx(['R1']))).toEqual({ result: 'APPLICABLE', reasons: ['ADDED_RULE_MATCHES'] });
  });
  it('an added rule is APPLICABLE whatever its enforcement effect', () => {
    for (const effect of ['DENY', 'REQUIRE_APPROVAL']) expect(ruleApplicability(null, rule({ ruleId: 'N', enforcement: { effect } }), ctx()).result).toBe('APPLICABLE');
  });
  it('an added rule whose scope does not match is UNRELATED', () => {
    expect(ruleApplicability(null, rule({ ruleId: 'N', scope: { resource: 'elsewhere' } }), ctx()).result).toBe('UNRELATED');
  });
});
describe('R30.1 scope matching: exact identifier or the whole-field wildcard', () => {
  it('"*" in every field matches', () => {
    const all = { agent: '*', useCase: '*', purpose: '*', resource: '*', operation: '*', environment: '*' };
    expect(ruleApplicability(null, rule({ ruleId: 'W', scope: all }), ctx()).result).toBe('APPLICABLE');
  });
  it('one field that differs prevents a match, even when the other five match', () => {
    for (const k of ['agent', 'useCase', 'purpose', 'resource', 'operation', 'environment'] as const) {
      const exact = { ...SCOPE, [k]: 'different' };
      expect(ruleApplicability(null, rule({ ruleId: 'X', scope: exact }), ctx()).result, k).toBe('UNRELATED');
    }
  });
  it('a partial wildcard, pattern, range or list in a scope field is unreadable, so UNDETERMINED, never matched', () => {
    for (const bad of ['tool-*', 'tool-[12]', 'a,b', 'a|b', '{a,b}', '?']) {
      expect(ruleApplicability(null, rule({ ruleId: 'B', scope: { resource: bad } }), ctx()).result, bad).toBe('UNDETERMINED');
    }
  });
});
describe('R30.5: enforcement content of a rule in the Approval\'s Applicable Rule Set', () => {
  it('a changed effect is APPLICABLE even when the new scope no longer matches', () => {
    const n = rule({ revision: 2, enforcement: { effect: 'DENY' }, scope: { resource: 'other-tool' } });
    expect(ruleApplicability(rule(), n, ctx(['R1'])).reasons).toEqual(['CHANGED_RULE_IN_APPLICABLE_SET']);
  });
  it('a changed approver role is APPLICABLE', () => {
    expect(ruleApplicability(rule({ enforcement: { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' } }), rule({ revision: 2, enforcement: { effect: 'REQUIRE_APPROVAL', approver_role: 'LEGAL_OWNER' } }), ctx(['R1'])).result).toBe('APPLICABLE');
  });
  it('removing a rule recorded in the approval is APPLICABLE even if its scope no longer matches the request', () => {
    expect(ruleApplicability(rule({ scope: { resource: 'other-tool' } }), null, ctx(['R1'])).reasons).toEqual(['REMOVED_RULE_IN_APPLICABLE_SET']);
  });
  it('key order inside the enforcement object does not make an unchanged rule look changed', () => {
    const a = rule({ enforcement: { effect: 'DENY', approver_role: 'X' } });
    const b = rule({ revision: 1, enforcement: { approver_role: 'X', effect: 'DENY' }, documentation: 'other words' });
    expect(ruleApplicability(a, b, ctx(['R1'])).reasons).toEqual(['DOCUMENTATION_ONLY']);
  });
});
describe('R30.6: Permissions', () => {
  it('a revoked Permission that authorizes the request is APPLICABLE', () => {
    expect(permissionApplicability(perm(), perm({ status: 'REVOKED' }), ctx())).toEqual({ result: 'APPLICABLE', reasons: ['PERMISSION_REVOKED'] });
  });
  it('a changed Permission (validity, fields, versions) that authorizes the request is APPLICABLE', () => {
    for (const change of [{ validUntil: '2026-12-01T00:00:00.000Z' }, { allowedFields: ['a'] }, { resourceVersions: ['2'] }]) {
      expect(permissionApplicability(perm(), perm(change), ctx()).result).toBe('APPLICABLE');
    }
  });
  it('a Permission for another agent, resource, operation, environment or purpose is UNRELATED', () => {
    for (const other of [{ agentId: 'a2' }, { resourceId: 'r2' }, { operation: 'READ' }, { environment: 'PRODUCTION' }, { purpose: 'other' }]) {
      expect(permissionApplicability(perm(other), perm({ ...other, status: 'REVOKED' }), ctx()).result).toBe('UNRELATED');
    }
  });
  it('a newly added Permission only grants, so it is UNRELATED; an unchanged one is UNRELATED', () => {
    expect(permissionApplicability(null, perm(), ctx()).result).toBe('UNRELATED');
    expect(permissionApplicability(perm(), perm(), ctx()).result).toBe('UNRELATED');
  });
  it('a removed Permission that authorized the request is APPLICABLE', () => {
    expect(permissionApplicability(perm(), null, ctx()).reasons).toEqual(['PERMISSION_REMOVED']);
  });
});
describe('R30.7: documentation-only edits', () => {
  it('are UNRELATED and are identified as documentation-only, for any request, including one the rule governs', () => {
    expect(ruleApplicability(rule(), rule({ documentation: 'reworded' }), ctx(['R1']))).toEqual({ result: 'UNRELATED', reasons: ['DOCUMENTATION_ONLY'] });
  });
  it('a scope change plus a documentation change is not documentation-only', () => {
    expect(ruleApplicability(rule(), rule({ documentation: 'x', scope: { resource: 'other-tool' } }), ctx()).result).toBe('APPLICABLE');
  });
});
describe('R30.8: missing or unreadable data is UNDETERMINED, never guessed', () => {
  // The third column says whether a Permission change is also undetermined: it needs the request's scope values, not the rule set.
  it.each([
    ['scope values missing', { scopeValues: null, applicableRuleSet: [] }, true],
    ['scope values not an object', { scopeValues: 'x', applicableRuleSet: [] }, true],
    ['a scope field missing', { scopeValues: { ...SCOPE, resource: undefined }, applicableRuleSet: [] }, true],
    ['a scope field empty', { scopeValues: { ...SCOPE, agent: '' }, applicableRuleSet: [] }, true],
    ['rule set not an array', { scopeValues: SCOPE, applicableRuleSet: { a: 1 } }, false],
    ['rule set holds a malformed entry', { scopeValues: SCOPE, applicableRuleSet: [{ revision: 1 }] }, false],
  ])('%s', (_name, c, permissionToo) => {
    expect(ruleApplicability(null, rule({ ruleId: 'N' }), c).result).toBe('UNDETERMINED');
    expect(permissionApplicability(perm(), perm({ status: 'REVOKED' }), c).result).toBe(permissionToo ? 'UNDETERMINED' : 'APPLICABLE');
  });
  it('an unreadable rule record is UNDETERMINED, and a result is never produced from a half-read rule', () => {
    expect(ruleApplicability(null, { ...rule(), scope: null as never }, ctx()).result).toBe('UNDETERMINED');
    expect(ruleApplicability(null, { ...rule(), ruleId: '' }, ctx()).result).toBe('UNDETERMINED');
  });
  it('UNDETERMINED reports why, so the cause can be recorded', () => {
    expect(ruleApplicability(null, rule({ ruleId: 'N' }), { scopeValues: null, applicableRuleSet: [] }).reasons).toContain('REQUEST_SCOPE_UNREADABLE');
  });
});
describe('R30.17 and combining results for one request', () => {
  it('an unrelated rule change leaves the request alone', () => {
    expect(ruleApplicability(rule({ ruleId: 'U', scope: { resource: 'other' } }), rule({ ruleId: 'U', revision: 2, enforcement: { effect: 'DENY' }, scope: { resource: 'other' } }), ctx(['R1'])).result).toBe('UNRELATED');
  });
  it('APPLICABLE beats UNDETERMINED beats UNRELATED (R30.13 before R30.8)', () => {
    expect(combineApplicability(['UNRELATED', 'UNDETERMINED', 'APPLICABLE'])).toBe('APPLICABLE');
    expect(combineApplicability(['UNRELATED', 'UNDETERMINED'])).toBe('UNDETERMINED');
    expect(combineApplicability(['UNRELATED'])).toBe('UNRELATED');
    expect(combineApplicability([])).toBe('UNRELATED');
  });
});
