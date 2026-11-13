import type { Decision, ReasonCode } from '../reason-codes';
import type { Classification } from '../redaction';

export type LifecycleStatus = 'DRAFT' | 'ACTIVE' | 'SUSPENDED' | 'RETIRED';

export interface AgentRow {
  id: string;
  name: string;
  version: string;
  status: LifecycleStatus;
  useCaseId: string;
  environment: string;
  approvedPurpose: string;
}
export interface UseCaseRow {
  id: string;
  status: LifecycleStatus;
  riskTier: string;
}
export interface FieldDef {
  name: string;
  classification: Classification;
}
export interface DatasetRow {
  id: string;
  name: string;
  version: string;
  status: 'ACTIVE' | 'RETIRED';
  fields: FieldDef[];
  linkedToUseCase: boolean;
}
export interface ToolRow {
  id: string;
  name: string;
  version: string;
  status: 'ACTIVE' | 'RETIRED';
  operation: string;
  riskLevel: string;
  linkedToUseCase: boolean;
}
export interface PermissionRow {
  id: string;
  agentId: string;
  resourceType: 'DATASET' | 'TOOL';
  resourceId: string;
  resourceVersions: string[];
  purpose: string;
  operation: string;
  environment: string;
  allowedFields: string[] | null;
  validFrom: Date;
  validUntil: Date;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
}
export interface RuleScope {
  agent: string;
  useCase: string;
  purpose: string;
  resource: string;
  operation: string;
  environment: string;
}
export interface PolicyRuleRow {
  ruleId: string;
  revision: number;
  scope: RuleScope;
  effect: 'REQUIRE_APPROVAL' | 'DENY';
  /** The Accountable Owner role that must approve (REQUIRE_APPROVAL rules). Absent means the default, BUSINESS_OWNER. */
  approverRole?: 'BUSINESS_OWNER' | 'DATA_OWNER' | 'SECURITY_OWNER' | 'LEGAL_OWNER';
}

/** Everything the pure engine may look at. Built by the server after the governance lock was taken. */
export interface RegistrySnapshot {
  agent: AgentRow | null;
  useCase: UseCaseRow | null;
  dataset: DatasetRow | null;
  tool: ToolRow | null;
  permissions: PermissionRow[];
  categorySuspended: boolean;
  policyVersion: string;
  rules: PolicyRuleRow[];
}

export interface EvalRequest {
  agentVersion: string;
  actionType: 'DATA_ACCESS' | 'TOOL_INVOCATION';
  resourceType: 'DATASET' | 'TOOL';
  resourceId: string;
  resourceVersion: string;
  operation: string;
  requestedFields: string[];
  declaredPurpose: string;
  environment: string;
}

export interface Finding {
  findingId: string;
  checkId: string;
  code: ReasonCode;
  detail: Record<string, string | number | boolean | null>;
}

export interface EvalResult {
  decision: Decision;
  findings: Finding[];
  primaryCode: ReasonCode | null;
  applicableRuleSet: { ruleId: string; revision: number }[];
  scopeValues: RuleScope;
  policyVersion: string;
  highImpact: boolean;
  resourceName: string | null;
}
