import { describe, expect, it } from 'vitest';
import { REQUESTER_HANDLE_PATTERN, requesterHandle } from '../../src/security/handle';

const SECRET = 'h'.repeat(40); // check-secrets:allow deliberate fake value
const scope = { generation: '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f6', integrationId: '00000000-0000-4000-8000-0000000000e1', accountId: '00000000-0000-4000-8000-0000000000a2' };

describe('requester handle (correlation only)', () => {
  it('is a stable 64-character hex value for the same generation, integration and account', () => {
    const a = requesterHandle(SECRET, scope);
    expect(a).toMatch(REQUESTER_HANDLE_PATTERN);
    expect(requesterHandle(SECRET, scope)).toBe(a);
  });

  it('differs for another account, another integration, another generation, or another secret', () => {
    const base = requesterHandle(SECRET, scope);
    expect(requesterHandle(SECRET, { ...scope, accountId: '00000000-0000-4000-8000-0000000000a3' })).not.toBe(base);
    expect(requesterHandle(SECRET, { ...scope, integrationId: '00000000-0000-4000-8000-0000000000e9' })).not.toBe(base);
    expect(requesterHandle(SECRET, { ...scope, generation: '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f7' })).not.toBe(base);
    expect(requesterHandle('x'.repeat(40), scope)).not.toBe(base); // check-secrets:allow deliberate fake value
  });

  it('does not contain or reveal the account id, and does not depend on any session reference', () => {
    const h = requesterHandle(SECRET, scope);
    expect(h).not.toContain(scope.accountId.replaceAll('-', ''));
    expect(h).not.toContain('pgg_rsr_');
    expect(requesterHandle.length).toBe(2); // takes only the secret and the scope: there is no reference parameter
  });
});
