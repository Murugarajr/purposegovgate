import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  evaluate,
  INTAKE_PRECEDENCE,
  type EvalRequest,
  type PermissionRow,
  type PolicyRuleRow,
  type ReasonCode,
  type RegistrySnapshot,
} from '../src';

const NOW = new Date('2026-11-13T12:00:00.000Z');
const PURPOSE = 'approved purpose';

interface Flags {
  agentMissing: boolean;
  agentStatus: 'ACTIVE' | 'SUSPENDED' | 'DRAFT' | 'RETIRED';
  versionMatches: boolean;
  useCaseActive: boolean;
  categorySuspended: boolean;
  purposeMatches: boolean;
  prohibitedField: boolean;
  datasetLinked: boolean;
  datasetVersionMatches: boolean;
  permission: boolean;
  highImpactRule: boolean;
}

function scenario(f: Flags): { req: EvalRequest; reg: RegistrySnapshot } {
  const fields = f.prohibitedField ? ['subject', 'salary_band'] : ['subject'];
  const permission: PermissionRow = {
    id: 'p1',
    agentId: 'agent-1',
    resourceType: 'DATASET',
    resourceId: 'ds-1',
    resourceVersions: ['1.0'],
    purpose: PURPOSE,
    operation: 'READ',
    environment: 'DEV',
    allowedFields: ['subject', 'salary_band'],
    validFrom: new Date('2026-01-01T00:00:00Z'),
    validUntil: new Date('2030-01-01T00:00:00Z'),
    status: 'ACTIVE',
  };
  const rule: PolicyRuleRow = {
    ruleId: 'RULE-X',
    revision: 1,
    scope: { agent: '*', useCase: '*', purpose: '*', resource: 'ds-1', operation: 'READ', environment: '*' },
    effect: 'REQUIRE_APPROVAL',
  };
  return {
    req: {
      agentVersion: f.versionMatches ? '1.0.0' : '9.9.9',
      actionType: 'DATA_ACCESS',
      resourceType: 'DATASET',
      resourceId: 'ds-1',
      resourceVersion: f.datasetVersionMatches ? '1.0' : '2.0',
      operation: 'READ',
      requestedFields: fields,
      declaredPurpose: f.purposeMatches ? PURPOSE : 'something else',
      environment: 'DEV',
    },
    reg: {
      agent: f.agentMissing
        ? null
        : { id: 'agent-1', name: 'A', version: '1.0.0', status: f.agentStatus, useCaseId: 'uc-1', environment: 'DEV', approvedPurpose: PURPOSE },
      useCase: { id: 'uc-1', status: f.useCaseActive ? 'ACTIVE' : 'SUSPENDED', riskTier: 'HIGH' },
      dataset: {
        id: 'ds-1',
        name: 'ds',
        version: '1.0',
        status: 'ACTIVE',
        linkedToUseCase: f.datasetLinked,
        fields: [
          { name: 'subject', classification: 'INTERNAL' },
          { name: 'salary_band', classification: 'PROHIBITED' },
        ],
      },
      tool: null,
      permissions: f.permission ? [permission] : [],
      categorySuspended: f.categorySuspended,
      policyVersion: '1.0.0',
      rules: f.highImpactRule ? [rule] : [],
    },
  };
}

function expectedCodes(f: Flags): Set<ReasonCode> {
  const s = new Set<ReasonCode>();
  if (f.agentMissing) return s.add('AGENT_NOT_REGISTERED');
  if (f.agentStatus !== 'ACTIVE') s.add('AGENT_NOT_ACTIVE');
  if (!f.versionMatches) s.add('AGENT_VERSION_MISMATCH');
  if (!f.useCaseActive) s.add('USE_CASE_NOT_ACTIVE');
  if (f.categorySuspended) s.add('ACTION_CATEGORY_SUSPENDED');
  if (!f.purposeMatches) s.add('PURPOSE_NOT_APPROVED');
  if (f.prohibitedField) s.add('PROHIBITED_FIELD_REQUESTED');
  if (!f.datasetLinked || !f.datasetVersionMatches || !f.permission) s.add('DATASET_ACCESS_NOT_APPROVED');
  if (f.highImpactRule) s.add('HUMAN_APPROVAL_REQUIRED');
  return s;
}

const flags = fc.record({
  agentMissing: fc.boolean(),
  agentStatus: fc.constantFrom('ACTIVE', 'SUSPENDED', 'DRAFT', 'RETIRED'),
  versionMatches: fc.boolean(),
  useCaseActive: fc.boolean(),
  categorySuspended: fc.boolean(),
  purposeMatches: fc.boolean(),
  prohibitedField: fc.boolean(),
  datasetLinked: fc.boolean(),
  datasetVersionMatches: fc.boolean(),
  permission: fc.boolean(),
  highImpactRule: fc.boolean(),
}) as fc.Arbitrary<Flags>;

describe('Q-01 policy engine precedence and determinism', () => {
  it('property: all findings recorded, primary code is the first in R33.1 order, result is deterministic', () => {
    fc.assert(
      fc.property(flags, (f) => {
        const { req, reg } = scenario(f);
        const a = evaluate(req, reg, NOW);
        const b = evaluate(req, reg, NOW);
        expect(b).toEqual(a); // R11.2 determinism
        const got = new Set(a.findings.map((x) => x.code));
        expect(got).toEqual(expectedCodes(f)); // every matching check is recorded as a Finding
        if (got.size === 0) {
          expect(a.decision).toBe('ALLOW');
          expect(a.primaryCode).toBeNull();
        } else {
          const first = INTAKE_PRECEDENCE.find((e) => got.has(e as ReasonCode));
          expect(a.primaryCode).toBe(first);
          const denies = [...got].some((c) => c !== 'HUMAN_APPROVAL_REQUIRED');
          expect(a.decision).toBe(denies ? 'DENY' : 'REQUIRE_APPROVAL');
        }
      }),
      { numRuns: 400 },
    );
  });

  const allGood: Flags = {
    agentMissing: false, agentStatus: 'ACTIVE', versionMatches: true, useCaseActive: true, categorySuspended: false,
    purposeMatches: true, prohibitedField: false, datasetLinked: true, datasetVersionMatches: true, permission: true, highImpactRule: false,
  };

  it('an approved read is ALLOW with no findings', () => {
    const { req, reg } = scenario(allGood);
    const r = evaluate(req, reg, NOW);
    expect(r.decision).toBe('ALLOW');
    expect(r.findings).toEqual([]);
    expect(r.applicableRuleSet).toEqual([]);
  });

  it('the HR case: unlinked dataset, no PROHIBITED field requested, primary is DATASET_ACCESS_NOT_APPROVED', () => {
    const { req, reg } = scenario({ ...allGood, datasetLinked: false, permission: false });
    const r = evaluate({ ...req, requestedFields: ['subject'] }, reg, NOW);
    expect(r.decision).toBe('DENY');
    expect(r.primaryCode).toBe('DATASET_ACCESS_NOT_APPROVED');
  });

  it('a PROHIBITED field outranks a missing permission, regardless of any permission or rule (R8.5)', () => {
    const { req, reg } = scenario({ ...allGood, prohibitedField: true, permission: true });
    expect(evaluate(req, reg, NOW).primaryCode).toBe('PROHIBITED_FIELD_REQUESTED');
  });

  it('permission window and status are enforced against the supplied clock only', () => {
    const { req, reg } = scenario(allGood);
    expect(evaluate(req, reg, new Date('2031-01-01T00:00:00Z')).primaryCode).toBe('DATASET_ACCESS_NOT_APPROVED');
    expect(evaluate(req, reg, new Date('2025-01-01T00:00:00Z')).primaryCode).toBe('DATASET_ACCESS_NOT_APPROVED');
    const revoked = { ...reg, permissions: reg.permissions.map((p) => ({ ...p, status: 'REVOKED' as const })) };
    expect(evaluate(req, revoked, NOW).primaryCode).toBe('DATASET_ACCESS_NOT_APPROVED');
  });

  it('tools: unregistered, unlinked, or unpermitted tools are denied; a financial tool needs approval when permitted', () => {
    const { req, reg } = scenario(allGood);
    const toolReq: EvalRequest = { ...req, actionType: 'TOOL_INVOCATION', resourceType: 'TOOL', resourceId: 't1', resourceVersion: '1.0', operation: 'FINANCIAL', requestedFields: [] };
    const tool = { id: 't1', name: 'refund', version: '1.0', status: 'ACTIVE' as const, operation: 'FINANCIAL', riskLevel: 'CRITICAL', linkedToUseCase: true };
    expect(evaluate(toolReq, { ...reg, tool: null }, NOW).primaryCode).toBe('TOOL_ACCESS_NOT_APPROVED');
    expect(evaluate(toolReq, { ...reg, tool }, NOW).primaryCode).toBe('TOOL_ACCESS_NOT_APPROVED');
    const perm: PermissionRow = { ...reg.permissions[0]!, resourceType: 'TOOL', resourceId: 't1', operation: 'FINANCIAL', allowedFields: null };
    const r = evaluate(toolReq, { ...reg, tool, permissions: [perm] }, NOW);
    expect(r.decision).toBe('REQUIRE_APPROVAL');
    expect(r.primaryCode).toBe('HUMAN_APPROVAL_REQUIRED');
  });

  it('Rule Applicability: exact or whole-field wildcard only', () => {
    const { req, reg } = scenario({ ...allGood, highImpactRule: true });
    const r = evaluate(req, reg, NOW);
    expect(r.applicableRuleSet).toEqual([{ ruleId: 'RULE-X', revision: 1 }]);
    const other = { ...reg, rules: [{ ...reg.rules[0]!, scope: { ...reg.rules[0]!.scope, resource: 'ds-2' } }] };
    expect(evaluate(req, other, NOW).applicableRuleSet).toEqual([]);
  });
});
