/** Plain-language labels. Status is always shown as text, never by colour alone. */

export function decisionLabel(decision: string | null, status: string): string {
  if (status === 'EXECUTED') return 'Allowed and completed';
  if (status === 'FAILED') return 'Allowed, but the operation failed';
  if (decision === 'DENY' || status === 'DENIED') return 'Denied';
  if (status === 'INCOMPLETE' || decision === 'UNKNOWN_OR_INCOMPLETE') return 'Not decided: information missing';
  if (status === 'AWAITING_APPROVAL') return 'Waiting for human approval';
  return status.replaceAll('_', ' ').toLowerCase();
}

export type Tone = 'good' | 'bad' | 'warn' | 'neutral';
export function decisionTone(decision: string | null, status: string): Tone {
  if (status === 'EXECUTED') return 'good';
  if (decision === 'DENY' || status === 'DENIED' || status === 'FAILED') return 'bad';
  if (status === 'INCOMPLETE' || status === 'AWAITING_APPROVAL') return 'warn';
  return 'neutral';
}

const EVENT_TEXT: Record<string, string> = {
  ACTION_REQUESTED: 'The agent asked to perform an action',
  POLICY_EVALUATED: 'The policy engine evaluated the request',
  EXECUTION_INTENT: 'The system recorded its intent to run the allowed read',
  DATA_ACCESS: 'The approved data read ran',
  EXECUTION_COMMITTED: 'The result and its evidence were committed together',
  EXECUTION_FAILED: 'The allowed operation failed and nothing was returned',
  REQUEST_REJECTED: 'The request was rejected before it was recorded',
  ENVIRONMENT_SEEDED: 'The environment was loaded with synthetic demo data',
};
export const eventText = (action: string): string => EVENT_TEXT[action] ?? action.replaceAll('_', ' ').toLowerCase();

export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function errorText(code: string, status: number): string {
  if (status === 0) return 'The server could not be reached. Check that it is running.';
  if (status === 401 && code === 'invalid_credentials') return 'Wrong username or password.';
  if (status === 401) return 'Your session has ended. Please sign in again.';
  if (status === 429) return 'Too many attempts. Wait a few minutes and try again.';
  if (status === 404) return 'That item was not found, or you are not allowed to see it.';
  if (status === 403) return 'The request was refused. Reload the page and try again.';
  if (status === 502 || status === 503) return 'The agent is not available right now. Try again in a moment.';
  return 'Something went wrong. Nothing was changed.';
}
