import { HIGH_IMPACT_OPERATIONS } from './policy/evaluate';

/** One Tool action that will need human approval, and the exact reason, for the tier-selection display (R7.3, R7.4, R7.5). */
export interface ApprovalAction {
  tool: string;
  operation: string;
  riskLevel: string;
  reasons: string[];
}
export interface ToolInfo {
  id: string;
  name: string;
  operation: string;
  riskLevel: string;
}
export interface RuleInfo {
  ruleId: string;
  scopeUseCase: string;
  scopeResource: string;
  scopeOperation: string;
  effect: string;
}

/**
 * Which actions of a use case will require human approval, computed from the SAME facts the policy engine uses: a Tool whose risk level is
 * CRITICAL or whose operation type is FINANCIAL, DEPLOYMENT or DESTRUCTIVE (R7.4), or a Tool operation a policy rule requires approval for
 * (R7.5). The use-case risk tier is not an input, because the engine does not use it. Pure: no I/O.
 */
export function actionsNeedingApproval(tools: ToolInfo[], rules: RuleInfo[], useCaseId: string): ApprovalAction[] {
  const out: ApprovalAction[] = [];
  for (const t of [...tools].sort((a, b) => a.name.localeCompare(b.name))) {
    const reasons: string[] = [];
    if (HIGH_IMPACT_OPERATIONS.has(t.operation)) reasons.push(`its operation type is ${t.operation}`);
    if (t.riskLevel === 'CRITICAL') reasons.push('its risk level is CRITICAL');
    for (const r of [...rules].sort((a, b) => a.ruleId.localeCompare(b.ruleId))) {
      if (r.effect !== 'REQUIRE_APPROVAL') continue;
      if ((r.scopeUseCase === '*' || r.scopeUseCase === useCaseId) && (r.scopeResource === '*' || r.scopeResource === t.id) && (r.scopeOperation === '*' || r.scopeOperation === t.operation)) {
        reasons.push(`policy rule ${r.ruleId} requires approval`);
      }
    }
    if (reasons.length) out.push({ tool: t.name, operation: t.operation, riskLevel: t.riskLevel, reasons });
  }
  return out;
}
