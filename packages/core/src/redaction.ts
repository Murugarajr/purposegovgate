export type Classification = 'PUBLIC' | 'INTERNAL' | 'SENSITIVE' | 'RESTRICTED' | 'PROHIBITED';

const SECRET_KEY = /(authorization|cookie|password|passwd|secret|token|api[-_]?key|credential|session[-_]?ref|requester[-_]?session|csrf|private[-_]?key)/i;
const SECRET_VALUE = /(pgg_(int|rsr|mcp|inb)_[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;

export const REDACTED = '[redacted]';

/** Removes known credential shapes from free text. */
export function scrubString(s: string): string {
  return s.replace(SECRET_VALUE, REDACTED);
}

/**
 * Deep copy with credential-like keys and values removed. Used on every audit payload, response DTO, log object and export
 * (R17.1). It never needs to know which keys exist; it removes by shape.
 */
export function redactSecrets<T>(value: T): T {
  if (typeof value === 'string') return scrubString(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? REDACTED : redactSecrets(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Allowlist redaction by field classification (R17.2): only PUBLIC and INTERNAL values pass. SENSITIVE, RESTRICTED and
 * PROHIBITED values, and any field without a known classification, are replaced by the field name and classification.
 */
export function redactRecord(
  record: Record<string, unknown>,
  classifications: Record<string, Classification | undefined>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(record)) {
    const c = classifications[field];
    out[field] = c === 'PUBLIC' || c === 'INTERNAL' ? redactSecrets(value) : `[redacted: ${field} ${c ?? 'UNCLASSIFIED'}]`;
  }
  return out;
}
