import { INTAKE_PRECEDENCE, selectPrimary } from '../precedence';
import type { Decision, ReasonCode } from '../reason-codes';
import type {
  EvalRequest,
  EvalResult,
  Finding,
  PermissionRow,
  RegistrySnapshot,
  RuleScope,
} from './types';

export const HIGH_IMPACT_OPERATIONS = new Set(['FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE']);

/** Decision from a set of Findings (R11.3): context problems, then any deny, then approval, then allow. */
export function decisionFor(findings: readonly Finding[]): Decision {
  const codes = new Set(findings.map((f) => f.code));
  if (codes.has('GOVERNANCE_CONTEXT_INCOMPLETE') || codes.has('POLICY_EVALUATION_FAILED')) {
    return 'UNKNOWN_OR_INCOMPLETE';
  }
  if ([...codes].some((c) => c !== 'HUMAN_APPROVAL_REQUIRED')) return 'DENY';
  return codes.has('HUMAN_APPROVAL_REQUIRED') ? 'REQUIRE_APPROVAL' : 'ALLOW';
}

export function primaryFor(findings: readonly Finding[]): ReasonCode | null {
  return selectPrimary(
    findings.map((f) => f.code),
    INTAKE_PRECEDENCE,
  );
}

const scopeMatches = (ruleValue: string, requestValue: string) => ruleValue === '*' || ruleValue === requestValue;

function permissionMatches(
  p: PermissionRow,
  req: EvalRequest,
  agentId: string,
  approvedPurpose: string,
  now: Date,
): boolean {
  return (
    p.status === 'ACTIVE' &&
    p.agentId === agentId &&
    p.resourceType === req.resourceType &&
    p.resourceId === req.resourceId &&
    p.resourceVersions.includes(req.resourceVersion) &&
    p.purpose === approvedPurpose &&
    p.operation === req.operation &&
    p.environment === req.environment &&
    p.validFrom.getTime() <= now.getTime() &&
    now.getTime() < p.validUntil.getTime() &&
    (req.resourceType === 'TOOL' ||
      (p.allowedFields !== null && req.requestedFields.every((f) => p.allowedFields!.includes(f))))
  );
}

/**
 * Pure, deterministic evaluation (R11.2). No I/O, no clock reads: `now` is server time passed in by the caller (R31.15).
 * Every applicable check records a Finding; the Primary Reason Code is chosen by the R33.1 precedence table.
 */
export function evaluate(req: EvalRequest, reg: RegistrySnapshot, now: Date): EvalResult {
  const findings: Finding[] = [];
  let seq = 0;
  const add = (checkId: string, code: ReasonCode, detail: Finding['detail'] = {}) => {
    findings.push({ findingId: `${checkId}#${seq++}`, checkId, code, detail });
  };

  const agent = reg.agent;
  const scopeValues: RuleScope = {
    agent: agent?.id ?? '(none)',
    useCase: agent?.useCaseId ?? '(none)',
    purpose: req.declaredPurpose,
    resource: req.resourceId,
    operation: req.operation,
    environment: req.environment,
  };
  const resourceName = (req.resourceType === 'DATASET' ? reg.dataset?.name : reg.tool?.name) ?? null;

  const finish = (highImpact: boolean, rules: EvalResult['applicableRuleSet']): EvalResult => ({
    decision: decisionFor(findings),
    findings,
    primaryCode: primaryFor(findings),
    applicableRuleSet: rules,
    scopeValues,
    policyVersion: reg.policyVersion,
    highImpact,
    resourceName,
  });

  if (!agent) {
    add('AGENT_REGISTRATION', 'AGENT_NOT_REGISTERED');
    return finish(false, []);
  }

  if (agent.status !== 'ACTIVE') add('AGENT_LIFECYCLE', 'AGENT_NOT_ACTIVE', { agentStatus: agent.status });
  if (req.agentVersion !== agent.version) add('AGENT_VERSION', 'AGENT_VERSION_MISMATCH');
  if (!reg.useCase || reg.useCase.status !== 'ACTIVE') {
    add('USE_CASE_LIFECYCLE', 'USE_CASE_NOT_ACTIVE', { useCaseStatus: reg.useCase?.status ?? null });
  }
  if (reg.categorySuspended) add('CATEGORY_SUSPENSION', 'ACTION_CATEGORY_SUSPENDED');
  if (req.declaredPurpose !== agent.approvedPurpose) add('PURPOSE', 'PURPOSE_NOT_APPROVED');

  let highImpact = false;
  if (req.resourceType === 'DATASET') {
    const ds = reg.dataset;
    if (!ds || ds.status !== 'ACTIVE') {
      add('DATASET_SCOPE', 'DATASET_ACCESS_NOT_APPROVED', { reason: ds ? 'retired' : 'unregistered' });
    } else {
      const byName = new Map(ds.fields.map((f) => [f.name, f.classification]));
      const prohibited = req.requestedFields.filter((f) => byName.get(f) === 'PROHIBITED');
      if (prohibited.length > 0) add('FIELD_CLASSIFICATION', 'PROHIBITED_FIELD_REQUESTED', { fields: prohibited.join(',') });
      const unknown = req.requestedFields.filter((f) => !byName.has(f));
      if (!ds.linkedToUseCase) add('DATASET_SCOPE', 'DATASET_ACCESS_NOT_APPROVED', { reason: 'not_linked' });
      else if (req.resourceVersion !== ds.version) add('DATASET_SCOPE', 'DATASET_ACCESS_NOT_APPROVED', { reason: 'version' });
      else if (unknown.length > 0) add('DATASET_SCOPE', 'DATASET_ACCESS_NOT_APPROVED', { reason: 'unknown_field' });
      else if (!reg.permissions.some((p) => permissionMatches(p, req, agent.id, agent.approvedPurpose, now))) {
        add('DATASET_SCOPE', 'DATASET_ACCESS_NOT_APPROVED', { reason: 'no_permission' });
      }
    }
  } else {
    const tool = reg.tool;
    if (!tool || tool.status !== 'ACTIVE') {
      add('TOOL_SCOPE', 'TOOL_ACCESS_NOT_APPROVED', { reason: tool ? 'retired' : 'unregistered' });
    } else {
      if (!tool.linkedToUseCase) add('TOOL_SCOPE', 'TOOL_ACCESS_NOT_APPROVED', { reason: 'not_linked' });
      else if (req.resourceVersion !== tool.version) add('TOOL_SCOPE', 'TOOL_ACCESS_NOT_APPROVED', { reason: 'version' });
      else if (!reg.permissions.some((p) => permissionMatches(p, req, agent.id, agent.approvedPurpose, now))) {
        add('TOOL_SCOPE', 'TOOL_ACCESS_NOT_APPROVED', { reason: 'no_permission' });
      }
      highImpact = HIGH_IMPACT_OPERATIONS.has(tool.operation) || tool.riskLevel === 'CRITICAL';
    }
  }

  const rules = reg.rules
    .filter(
      (r) =>
        scopeMatches(r.scope.agent, scopeValues.agent) &&
        scopeMatches(r.scope.useCase, scopeValues.useCase) &&
        scopeMatches(r.scope.purpose, scopeValues.purpose) &&
        scopeMatches(r.scope.resource, scopeValues.resource) &&
        scopeMatches(r.scope.operation, scopeValues.operation) &&
        scopeMatches(r.scope.environment, scopeValues.environment),
    )
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId));
  for (const r of rules) {
    if (r.effect === 'REQUIRE_APPROVAL') highImpact = true;
  }
  if (highImpact) add('HIGH_IMPACT', 'HUMAN_APPROVAL_REQUIRED');

  return finish(
    highImpact,
    rules.map((r) => ({ ruleId: r.ruleId, revision: r.revision })),
  );
}
