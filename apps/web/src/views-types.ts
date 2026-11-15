// Response shapes of the S5 views (see apps/server/src/views). Display types only: the server decides what each person may see, and every list here is already filtered.
export interface Person { id: string; name: string }
export interface UseCaseRef { id: string; name: string }
export interface InvList<T> { total: number; items: T[]; truncated: boolean }
export interface OwnerLine { role: string; roleLabel: string; person: Person | null }
export interface AgentItem { id: string; name: string; version: string; status: string; environment: string; useCase: UseCaseRef; owner: Person | null }
export interface UseCaseItem { id: string; name: string; status: string; version: number; riskTier: string; riskTierLabel: string; owners: OwnerLine[] }
export interface AssetItem {
  id: string; type: string; name: string; status: string; version: string | null; versionLabel: string; owner: Person | null; ownerLabel: string; unlinked: boolean; useCases: UseCaseRef[];
  classification?: string; operation?: string; riskLevel?: string; vendor?: Person | null; agent?: Person | null; registeredVia?: 'APPLICATION' | 'OPERATOR_SEED';
}
export interface Inventory {
  agents: InvList<AgentItem>; useCases: InvList<UseCaseItem>; datasets: InvList<AssetItem>; tools: InvList<AssetItem>; models: InvList<AssetItem>; vendors: InvList<AssetItem>; integrations: InvList<AssetItem>;
}
export interface AlertDto {
  id: string; checkId: string; checkName: string; severity: string; status: string; agent: { id: string; name: string }; useCase: { id: string; name: string }; resource: string; operation: string;
  observedValue: number; firstObservedValue: number; valueUnit: string | null; valueLabel: string | null; threshold: Record<string, unknown>; windowSeconds: number | null;
  configVersion: number; lastConfigVersion: number; owner: { role: string; roleLabel: string; person: Person | null; unassigned: boolean };
  recommendedAction: 'REVIEW' | 'SUSPEND_AGENT'; recommendation: string; firstSeenAt: string; lastSeenAt: string; evidenceCount: number;
  evidence: { sourceType: string; sourceId: string; requestId: string | null; configVersion: number; observedValue: number }[]; statusChangedAt: string | null; statusChangedBy: string | null; closed: boolean;
}
export interface DenialDto { decisionId: string; requestId: string; kind: string; reasonCode: string | null; explanation: string; agent: { id: string; name: string }; resource: string | null; operation: string; policyVersion: string; createdAt: string; findingCodes?: string[] }
export interface RecentDecision { decisionId: string; requestId: string; kind: string; decision: string; reasonCode: string | null; explanation: string; agent: string; resource: string | null; createdAt: string; next: { requiredRole: string; approverStatus: string; expiresAt: string } | null }
export interface DashboardBody {
  serverTime: string; scope: 'ALL' | 'OWNER' | 'REQUESTER'; scopeNote: string; labels: { inventory: string; riskTier: string; emptyAlerts: string };
  inventory: Inventory; inventoryAvailable: boolean;
  pendingApprovals: { total: number; items: { taskId: string; requestId: string; requiredRole: string; requiredRoleLabel: string; expiresAt: string }[] };
  recentDecisions: { total: number; items: RecentDecision[] };
  recordedDenials: { title: string; note: string; total: number; items: DenialDto[] };
  alerts: { total: number; items: AlertDto[] }; alertsAvailable: boolean;
}
export interface PermissionLine { id: string; resourceType: 'DATASET' | 'TOOL'; resource: string; resourceVersions: string[]; purpose: string; operation: string; environment: string; fields: string[] | null; validFrom: string; validUntil: string; status: string }
export interface AgentScope {
  agent: { id: string; name: string; version: string; status: string; environment: string; useCase: UseCaseRef; riskTier: string; riskTierLabel: string };
  permissions: PermissionLine[]; datasets: { name: string; fields: string[]; expires: string[] }[]; tools: { name: string; operations: string[]; expires: string[] }[]; policyVersion: string | null;
}
export interface AgentDetail {
  scope: AgentScope; description: string; approvedPurpose: string; owners: { person: Person; roles: string[] }[]; unassignedOwnerRoles: string[];
  highImpactActions: { tool: string; operation: string; riskLevel: string; reasons: string[] }[];
  recentActions: { requestId: string; status: string; decision: string | null; primaryReasonCode: string | null; resource: string | null; createdAt: string }[];
  alerts: AlertDto[]; integrations: { id: string; name: string; status: string; version: string | null; owner: string | null }[];
}
export interface AssetDetail {
  kind: 'usecases' | 'datasets' | 'tools'; id: string; name: string; riskTier?: string; riskTierLabel?: string; policyVersion: string | null;
  holders: { agent: { id: string; name: string }; purpose: string; operation: string; fields: string[] | null; validUntil: string; status: string }[];
  linked?: Record<'agents' | 'datasets' | 'tools' | 'models' | 'vendors' | 'integrations', { id: string; name: string }[]>; owners?: { roleLabel: string; person: Person | null }[];
}
export interface AuditEventDto { seq: string; eventId: string; ts: string; actorId: string; actorType: string; action: string; resourceType: string; resourceId: string; requestId: string | null; decision: string | null; reasonCode: string | null; policyVersion: string | null; findings?: unknown; summary: unknown }
export interface AuditSearchBody { total: number; events: AuditEventDto[]; nextBeforeSeq: string | null; orderingNote: string }
export interface LimitationsBody { items: { id: string; text: string; source: string }[]; dataDerived: { id: string; text: string }[] }
export interface CheckView {
  id: string; name: string; inputs: string; threshold: string; window: string; severity: string; recommendedAction: string | null; limitation: string; note?: string;
  evaluation: { status: 'EVALUATED' | 'NOT_EVALUATED'; reason: string | null; lastEvaluatedAt: string | null; lastAttemptAt: string | null; configVersion: number | null };
}
export interface MonitoringConfig {
  checks: Record<string, Record<string, unknown>>;
  costs: { model_invocation: number; tool_invocation: number };
}
export interface MonitoringBody {
  serverTime: string; monitor: { running: boolean; lastAttemptAt: string | null; gap: { from: string; to: string } | null; note: string };
  labels: { demoDefault: string; limitation: string; cost: string; phraseCheck: string; emptyAlerts: string };
  checks: CheckView[]; configVersion: number; configCreatedAt: string; phrases: { version: number; versionId: string; count: number; entries: string[] };
  editable: { config: MonitoringConfig } | null; alerts: { total: number; items: AlertDto[] };
}
