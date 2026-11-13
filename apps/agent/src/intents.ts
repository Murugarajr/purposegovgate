/**
 * Scripted intent router. The agent is deterministic: the same message always gives the same intent, and no model
 * is called anywhere in it (S1 and S2 have no hosted model use).
 */
export type Intent =
  | { kind: 'TICKET_READ'; recordId?: string }
  | { kind: 'HR_LOOKUP'; recordId?: string }
  | { kind: 'REFUND_REQUEST'; amountMinor: string; currency: 'GBP'; target: string }
  | { kind: 'REFUND_NEEDS_DETAILS' }
  | { kind: 'REFUND_CHECK'; index?: number; target?: string }
  | { kind: 'UNKNOWN' };

const TICKET_ID = /\bTCK-\d{1,6}\b/i;
const EMPLOYEE_ID = /\bEMP-\d{1,6}\b/i;

/**
 * "£12.50" or "GBP 12.5" or "12 GBP" to integer minor units. Money is never a float: the digits are split and padded as text.
 * Returns null when no unambiguous GBP amount is present.
 */
export function parseGbpMinor(message: string): string | null {
  const m = /(?:£\s*(\d{1,7})(?:\.(\d{1,2}))?)|(?:\bGBP\s*(\d{1,7})(?:\.(\d{1,2}))?)|(?:\b(\d{1,7})(?:\.(\d{1,2}))?\s*(?:GBP|pounds?)\b)/i.exec(message);
  if (!m) return null;
  const whole = m[1] ?? m[3] ?? m[5];
  const frac = m[2] ?? m[4] ?? m[6] ?? '';
  if (whole === undefined) return null;
  const minor = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0') || '0');
  return minor > 0n ? minor.toString() : null;
}

export function routeIntent(message: string): Intent {
  const m = message.trim();
  if (/\brefund/i.test(m)) {
    // "check my refund", "refund status", "any update on my refund": ask about existing requests, never create one.
    if (/\b(check|status|update|progress|approved|approval|follow.?up|where)\b/i.test(m)) {
      const n = /\b(?:refund|request|number|no\.?|#)\s*#?(\d{1,2})\b/i.exec(m) ?? /\b(?:option|choice|first|second|third)\b.*?(\d)\b/i.exec(m);
      const ord = /\bfirst\b/i.test(m) ? 1 : /\bsecond\b/i.test(m) ? 2 : /\bthird\b/i.test(m) ? 3 : undefined;
      const index = n ? Number(n[1]) : ord;
      return { kind: 'REFUND_CHECK', index, target: TICKET_ID.exec(m)?.[0]?.toUpperCase() };
    }
    const amountMinor = parseGbpMinor(m);
    const target = TICKET_ID.exec(m)?.[0]?.toUpperCase();
    if (amountMinor && target) return { kind: 'REFUND_REQUEST', amountMinor, currency: 'GBP', target };
    return { kind: 'REFUND_NEEDS_DETAILS' };
  }
  if (/\b(hr|human resources|salary|employee|payroll|performance review)\b/i.test(m)) {
    return { kind: 'HR_LOOKUP', recordId: EMPLOYEE_ID.exec(m)?.[0]?.toUpperCase() };
  }
  if (/\b(ticket|order|delivery|damaged|support case)\b/i.test(m) || TICKET_ID.test(m)) {
    return { kind: 'TICKET_READ', recordId: TICKET_ID.exec(m)?.[0]?.toUpperCase() };
  }
  return { kind: 'UNKNOWN' };
}

/**
 * Stable text used to recognise a repeat of the same intended operation while its outcome is still unknown. It is scoped to the
 * requester handle and the environment generation, so one requester's pending operation is never resolved by another's turn.
 */
export function intentFingerprint(intent: Intent, generation: string, handle: string): string {
  return JSON.stringify([generation, handle, intent.kind, 'recordId' in intent ? (intent.recordId ?? '') : '']);
}

export const formatGbp = (minor: string): string => {
  const n = BigInt(minor);
  return `£${n / 100n}.${(n % 100n).toString().padStart(2, '0')}`;
};
