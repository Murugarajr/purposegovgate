/** Typed client for the human API. Authentication is the HttpOnly session cookie, which JavaScript cannot read. */

export interface Account {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
}
export interface SessionBody {
  account: Account;
  csrfToken: string;
  environmentGeneration: string | null;
  /** True while the environment is in Reset Maintenance Mode (R29.10). */
  maintenance: boolean;
}
export interface TurnAction {
  requestId: string;
  decision: string | null;
  status: string;
  primaryReasonCode: string | null;
  replay: boolean;
}
export interface Turn {
  reply: string;
  outcome: string;
  action?: TurnAction;
  records?: Record<string, unknown>[];
  receipt?: Record<string, unknown>;
  /** S4: a drafted reply exists. Only its identity travels here; the text is fetched through the Requester's own release route. */
  draft?: { requestId: string; hostedState: string };
}
export interface QueueTask {
  taskId: string;
  requestId: string;
  agent: string;
  action: string;
  resource: string;
  riskTier: string;
  requester: string;
  requestedAt: string;
  expiresAt: string;
  requiredRole: string;
  policyVersion: string | null;
  requestDigest: string;
  parameters: { field: string; value: string | null; classification: string }[];
  canDecide: boolean;
  reason: 'REQUESTER_CANNOT_APPROVE' | 'NO_ELIGIBLE_APPROVER' | null;
}
/** Display-only: derived by the server from the stored expiry time and SERVER time. Never an authorization input. */
export interface ExpiryLabel {
  kind: 'TASK' | 'APPROVAL';
  expiresAt: string;
  reached: boolean;
}
export interface RequestSummary {
  id: string;
  status: string;
  expiry?: ExpiryLabel | null;
  decision: string | null;
  primaryReasonCode: string | null;
  actionType: string;
  resourceName: string | null;
  requester: string | null;
  createdAt: string;
  /** S4: the hosted label (in_flight, completed_pending_release, released, failed, outcome_unknown, withheld), or null for a local request. */
  hostedState?: string | null;
}
/** The answer to an Output Release Request (R32.11). The text is protected output: it is rendered as plain text only. */
export interface ReleaseBody {
  status: string;
  release: 'RELEASED' | 'WITHHELD' | 'NOT_AVAILABLE';
  primary_reason_code: string | null;
  explanation: string;
  hosted_state?: string;
  output?: { text: string; sha256: string };
}
export interface OutboxEntry {
  id: string;
  requestId: string;
  body: string;
  createdAt: string;
  synthetic: boolean;
  delivered: boolean;
}
export interface TimelineEvent {
  seq: string;
  ts: string;
  actorId: string;
  actorType: string;
  action: string;
  resourceType: string;
  resourceId: string;
  decision: string | null;
  reasonCode: string | null;
  policyVersion: string | null;
  findings?: { code: string; checkId: string }[] | null;
  summary: Record<string, unknown>;
}
export interface Timeline {
  request: RequestSummary & { policyVersion: string | null };
  orderingNote: string;
  events: TimelineEvent[];
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: Record<string, unknown> | null = null) {
    super(`${status} ${code}`);
    this.name = 'ApiError';
  }
}

let csrfToken: string | null = null;
let onMaintenance: (() => void) | null = null;
/** The shell is told when any response says the environment is in maintenance, so its banner appears without a reload. */
export const setMaintenanceListener = (fn: (() => void) | null) => {
  onMaintenance = fn;
};
export const setCsrfToken = (t: string | null) => {
  csrfToken = t;
};
let onUnauthenticated: (() => void) | null = null;
/**
 * The shell is told when a call made with a session is answered "unauthenticated" (the session ended or expired), so it removes the protected view and asks for sign-in again at the same
 * address. The session probe and the login call are excluded: for them a 401 is the expected answer, not an expiry. The server enforces the session on every call either way.
 */
export const setUnauthenticatedListener = (fn: (() => void) | null) => {
  onUnauthenticated = fn;
};

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method === 'POST' && csrfToken) headers['x-csrf-token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network_error');
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const body = json as { error?: string; primary_reason_code?: string } | null;
    if (body?.error === 'ENVIRONMENT_RESET_IN_PROGRESS' || body?.primary_reason_code === 'ENVIRONMENT_RESET_IN_PROGRESS') onMaintenance?.();
    if (res.status === 401 && body?.error === 'unauthenticated' && path !== '/session' && path !== '/login') onUnauthenticated?.();
    throw new ApiError(res.status, body?.error ?? 'request_failed', json as Record<string, unknown> | null);
  }
  return json as T;
}

export interface GovernanceState {
  serverTime: string;
  configVersion: number;
  useCases: { id: string; name: string; status: string; riskTier: string; version: number; owners: Record<string, { id: string; name: string } | null> }[];
  agents: { id: string; name: string; status: string; useCaseId: string }[];
  suspensions: { id: string; targetType: string; agentId: string | null; useCaseId: string | null; operation: string | null; reason: string; suspendedBy: string; suspendedAt: string; resumedAt: string | null; open: boolean; superseded: boolean }[];
  suspensionRequests: { id: string; targetType: string; agentId: string | null; useCaseId: string; operation: string | null; reason: string; requestedBy: string; requestedAt: string; status: string; mine: boolean }[];
  permissions: { id: string; agentId: string; agent: string; resource: string; operation: string; purpose: string; validUntil: string; status: string }[];
  proposals: { id: string; useCaseId: string; useCase: string; fromTier: string; toTier: string; reason: string; baseRevision: number; digest: string; proposedBy: string; expiresAt: string; status: string; mine: boolean }[];
  blocked: { requestId: string; agent: string; resource: string | null; useCaseId: string; previousStatus: string | null; createdAt: string; causes: { causeId: string; kind: string; entityId: string; configVersion: number | null; reasons: string[] }[]; expiresAt: string | null; expiryReached: boolean }[];
  accounts: { id: string; name: string; roles: string[] }[];
  tierGuidance: { useCaseId: string; actions: { tool: string; operation: string; riskLevel: string; reasons: string[] }[] }[];
  /** R2.3, Administrator only. `credential` is a state, never a value: this browser never receives an integration key or its hash. */
  integrations: { id: string; name: string; description: string; agentId: string; agent: string; vendorId: string | null; vendor: string | null; version: string | null; ownerId: string | null; owner: string | null; status: string; credential: 'ISSUED' | 'NOT_ISSUED'; registeredVia: 'APPLICATION' | 'OPERATOR_SEED'; metadataRecorded: boolean }[];
  vendors: { id: string; name: string; status: string }[];
}
export interface PlanSummary {
  base_config_version: number;
  authoritative: false;
  changes: { section: string; key: string; op: string; fields: string[] }[];
  problems: { code: string; section?: string; key?: string; message: string }[];
  downgrade_proposal_only: boolean;
  tier_changes: { use_case_id: string; from: string; to: string }[];
}
export const api = {
  /** S5 views: plain GET and POST of the human API (session cookie, and the CSRF token on POST). The server decides what each caller may see or do. */
  get: <T,>(path: string) => request<T>('GET', path),
  post: <T = Record<string, unknown>>(path: string, body: unknown) => request<T>('POST', path, body),
  govState: () => request<GovernanceState>('GET', '/governance/state'),
  govConfig: () => request<{ config_version: number; document: unknown }>('GET', '/governance/config'),
  govPost: <T = Record<string, unknown>>(path: string, body: unknown) => request<T>('POST', `/governance/${path}`, body),
  govDiff: (document: unknown) => request<PlanSummary>('POST', '/governance/config/diff', { document }),
  session: () => request<SessionBody>('GET', '/session'),
  login: (username: string, password: string) => request<SessionBody>('POST', '/login', { username, password }),
  logout: () => request<{ ok: boolean }>('POST', '/logout', {}),
  chat: (message: string) => request<{ turn: Turn }>('POST', '/demo/chat', { message }),
  requests: () => request<{ requests: RequestSummary[] }>('GET', '/requests'),
  timeline: (id: string) => request<Timeline>('GET', `/requests/${encodeURIComponent(id)}/timeline`),
  approvalTasks: () => request<{ tasks: QueueTask[] }>('GET', '/approval-tasks'),
  decide: (taskId: string, decision: 'APPROVE' | 'REJECT', requestDigest: string, comment?: string) =>
    request<{ decision: string; request_status: string }>('POST', `/approval-tasks/${encodeURIComponent(taskId)}/decision`, {
      decision,
      request_digest: requestDigest,
      ...(comment ? { comment } : {}),
    }),
  releaseDraft: (id: string) => request<ReleaseBody>('POST', `/requests/${encodeURIComponent(id)}/release`, {}),
  outbox: () => request<{ label: string; entries: OutboxEntry[] }>('GET', '/outbox'),
  exportEvidence: (id: string) => request<Record<string, unknown>>('POST', `/requests/${encodeURIComponent(id)}/export`, {}),
};
