/** Plain-language labels. Status is always shown as text, never by colour alone. */

export function decisionLabel(decision: string | null, status: string): string {
  if (status === 'EXECUTED') return 'Allowed and completed';
  if (status === 'FAILED') return 'Allowed, but the operation failed';
  if (decision === 'DENY' || status === 'DENIED') return 'Denied';
  if (status === 'AUTHORIZED') return 'Approved, waiting to run';
  if (status === 'EXPIRED') return 'Expired';
  if (status === 'INCOMPLETE' || decision === 'UNKNOWN_OR_INCOMPLETE') return 'Not decided: information missing';
  if (status === 'AWAITING_APPROVAL') return 'Waiting for human approval';
  return status.replaceAll('_', ' ').toLowerCase();
}

export type Tone = 'good' | 'bad' | 'warn' | 'neutral';
export function decisionTone(decision: string | null, status: string): Tone {
  if (status === 'EXECUTED') return 'good';
  if (decision === 'DENY' || status === 'DENIED' || status === 'FAILED' || status === 'EXPIRED') return 'bad';
  if (status === 'INCOMPLETE' || status === 'AWAITING_APPROVAL' || status === 'AUTHORIZED') return 'warn';
  return 'neutral';
}

const EVENT_TEXT: Record<string, string> = {
  ACTION_REQUESTED: 'The agent asked to perform an action',
  POLICY_EVALUATED: 'The policy engine evaluated the request',
  EXECUTION_INTENT: 'The system recorded its intent to run the allowed read',
  DATA_ACCESS: 'The approved data read ran',
  EXECUTION_COMMITTED: 'The result and its evidence were committed together',
  EXECUTION_FAILED: 'The allowed operation failed and nothing was returned or applied',
  REQUEST_REJECTED: 'The request was rejected before it was recorded',
  ENVIRONMENT_SEEDED: 'The environment was loaded with synthetic demo data',
  APPROVAL_TASK_CREATED: 'An approval task was created for the accountable owner',
  APPROVAL_DECIDED: 'The accountable owner decided the approval task',
  APPROVAL_DECISION_REJECTED: 'A decision on the approval task was refused',
  TOOL_CALL: 'The approved tool ran against the local synthetic fixture',
  REVALIDATION_FAILED: 'The request was checked again at execution time and failed',
  RECEIPT_RETURNED: 'A receipt was returned after a fresh authorization check',
  RECEIPT_WITHHELD: 'A receipt was withheld after a fresh authorization check',
  EVIDENCE_EXPORTED: 'An evidence bundle was exported',
  AUDIT_MODIFICATION_REJECTED: 'An attempt to change an audit record was rejected',
  DISPATCH_RESERVED: 'The model call was reserved and recorded before anything was sent',
  HOSTED_RESULT_RECORDED: 'The provider\'s result was stored (its text is protected and not shown here)',
  HOSTED_RESULT_FAILED: 'The provider reported that it did not process the request',
  HOSTED_OUTCOME_UNKNOWN: 'The outcome of the model call is not known, and the call is never sent again',
  HOSTED_LATE_RESULT: 'A result arrived after the outcome was recorded as unknown; it was kept as evidence only and never released',
  HOSTED_RELEASED: 'The stored output was released for the first time',
  OUTPUT_RELEASE_ATTEMPT: 'An output release was attempted and decided (output returned in response, or withheld)',
  OUTPUT_RELEASE_REJECTED: 'An output release request was rejected before it was decided',
  OUTPUT_RELEASE_REVIEW_NEEDED: 'A release could not be decided safely and was routed for review',
  APPROVAL_TASK_INVALIDATED: 'The approval task was invalidated',
  APPROVAL_INVALIDATED: 'The approval was invalidated',
  ACTION_REQUEST_DENIED_BY_GOVERNANCE: 'A governance change closed the request',
};
export const eventText = (action: string): string => EVENT_TEXT[action] ?? action.replaceAll('_', ' ').toLowerCase();

export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

const DECISION_ERRORS: Record<string, string> = {
  REQUESTER_CANNOT_APPROVE: 'You cannot approve your own request. A different eligible approver is required.',
  APPROVER_NOT_ELIGIBLE: 'You are not the accountable owner who can decide this task.',
  APPROVAL_TASK_NOT_PENDING: 'This task was already decided.',
  APPROVAL_EXPIRED: 'This task has expired. The request will not run.',
  APPROVAL_INVALIDATED: 'This task is no longer valid. The request will not run.',
  APPROVAL_REQUEST_MISMATCH: 'The request changed since you opened it. Reload the queue and review it again.',
  APPROVAL_PARAMETERS_NOT_VISIBLE: 'A parameter of this request cannot be shown to you, so it cannot be approved. You can still reject it.',
  POLICY_APPLICABILITY_UNKNOWN: 'This request is under review and cannot be decided yet.',
  AUDIT_WRITE_FAILED: 'The decision could not be recorded, so nothing changed. Try again.',
  busy: 'The system is busy and nothing changed. Try again.',
};

export function errorText(code: string, status: number): string {
  if (DECISION_ERRORS[code]) return DECISION_ERRORS[code]!;
  if (status === 0) return 'The server could not be reached. Check that it is running.';
  if (status === 401 && code === 'invalid_credentials') return 'Wrong username or password.';
  if (status === 401) return 'Your session has ended. Please sign in again.';
  if (status === 429) return 'Too many attempts. Wait up to 30 seconds and try again.';
  if (status === 503 && code === 'server_fenced') return 'The service is temporarily unavailable. Please try again shortly.';
  if (status === 404) return 'That item was not found, or you are not allowed to see it.';
  if (status === 403) return 'The request was refused. Reload the page and try again.';
  if (status === 502 || status === 503) return 'The agent is not available right now. Try again in a moment.';
  return 'Something went wrong. Nothing was changed.';
}
