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
export interface RequestSummary {
  id: string;
  status: string;
  decision: string | null;
  primaryReasonCode: string | null;
  actionType: string;
  resourceName: string | null;
  requester: string | null;
  createdAt: string;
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
  constructor(readonly status: number, readonly code: string) {
    super(`${status} ${code}`);
    this.name = 'ApiError';
  }
}

let csrfToken: string | null = null;
export const setCsrfToken = (t: string | null) => {
  csrfToken = t;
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
  if (!res.ok) throw new ApiError(res.status, (json as { error?: string } | null)?.error ?? 'request_failed');
  return json as T;
}

export const api = {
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
  exportEvidence: (id: string) => request<Record<string, unknown>>('POST', `/requests/${encodeURIComponent(id)}/export`, {}),
};
