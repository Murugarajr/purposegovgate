import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { redactRecord, redactSecrets, scrubString, type Classification } from '../src';

const SENSITIVE_VALUE = 'alex.synthetic@example.test';
const RESTRICTED_VALUE = 'RESTRICTED-MARKER-NOTE-001';

describe('Q-02 redaction (module level)', () => {
  const classes: Record<string, Classification> = {
    ticket_id: 'INTERNAL',
    status: 'PUBLIC',
    customer_email: 'SENSITIVE',
    notes: 'RESTRICTED',
    band: 'PROHIBITED',
  };
  it('passes PUBLIC and INTERNAL, replaces everything else with field name and classification', () => {
    const out = redactRecord(
      { ticket_id: 'TCK-1', status: 'OPEN', customer_email: SENSITIVE_VALUE, notes: RESTRICTED_VALUE, band: 'B', extra: 'x' },
      classes,
    );
    expect(out.ticket_id).toBe('TCK-1');
    expect(out.status).toBe('OPEN');
    expect(out.customer_email).toBe('[redacted: customer_email SENSITIVE]');
    expect(out.notes).toBe('[redacted: notes RESTRICTED]');
    expect(out.band).toBe('[redacted: band PROHIBITED]');
    expect(out.extra).toBe('[redacted: extra UNCLASSIFIED]');
    expect(JSON.stringify(out)).not.toContain(SENSITIVE_VALUE);
    expect(JSON.stringify(out)).not.toContain(RESTRICTED_VALUE);
  });

  it('property: seeded SENSITIVE/RESTRICTED values never appear, wherever the record keys are placed', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.constantFrom('ticket_id', 'status', 'customer_email', 'notes', 'band', 'zzz'), fc.string(), {
          minKeys: 1,
        }),
        fc.string({ minLength: 6 }),
        (record, marker) => {
          const secret = `SECRET-${marker}`;
          const r = { ...record, customer_email: secret, notes: secret, band: secret, zzz: secret };
          expect(JSON.stringify(redactRecord(r, classes))).not.toContain(secret);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('drops credential-shaped keys and values (R17.1)', () => {
    const out = redactSecrets({
      authorization: 'Bearer abcdefghijklmnop',
      nested: { password: 'p', requesterSessionReference: 'pgg_rsr_abcdefghijkl', ok: 'fine' },
      list: ['pgg_int_abcdefghijklmnop', 'plain'], // check-secrets:allow deliberate fake value
      note: 'sent Bearer abcdefghijklmnopqrst to server',
    });
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/abcdefghijkl/);
    expect(text).toContain('fine');
    expect(text).toContain('plain');
    expect(scrubString('x pgg_mcp_abcdefghijklmnop y')).toBe('x [redacted] y'); // check-secrets:allow deliberate fake value
  });
});
