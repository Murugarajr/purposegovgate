/**
 * Scripted intent router. The agent is deterministic: the same message always gives the same intent, and no model
 * is called anywhere in it (S1 has no hosted model use).
 */
export type Intent =
  | { kind: 'TICKET_READ'; recordId?: string }
  | { kind: 'HR_LOOKUP'; recordId?: string }
  | { kind: 'REFUND' }
  | { kind: 'UNKNOWN' };

const TICKET_ID = /\bTCK-\d{1,6}\b/i;
const EMPLOYEE_ID = /\bEMP-\d{1,6}\b/i;

export function routeIntent(message: string): Intent {
  const m = message.trim();
  // Refunds first: a refund message that mentions a ticket is still a refund request (later slice).
  if (/\brefund/i.test(m)) return { kind: 'REFUND' };
  if (/\b(hr|human resources|salary|employee|payroll|performance review)\b/i.test(m)) {
    return { kind: 'HR_LOOKUP', recordId: EMPLOYEE_ID.exec(m)?.[0]?.toUpperCase() };
  }
  if (/\b(ticket|order|delivery|damaged|support case)\b/i.test(m) || TICKET_ID.test(m)) {
    return { kind: 'TICKET_READ', recordId: TICKET_ID.exec(m)?.[0]?.toUpperCase() };
  }
  return { kind: 'UNKNOWN' };
}

/** Stable text used to recognise a repeat of the same intended operation while its outcome is still unknown. */
export function intentFingerprint(intent: Intent, generation: string): string {
  return JSON.stringify([generation, intent.kind, 'recordId' in intent ? (intent.recordId ?? '') : '']);
}
