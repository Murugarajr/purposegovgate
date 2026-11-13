import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalMaterialParams, digestsEqual, requestDigest, uuidv7, type MaterialParams } from '../src';

const base: MaterialParams = {
  agent: 'a1',
  agentVersion: '1.0.0',
  actionType: 'DATA_ACCESS',
  resource: 'r1',
  resourceVersion: '1.0',
  operation: 'READ',
  fields: ['subject', 'ticket_id'],
  declaredPurpose: 'purpose',
  environment: 'DEV',
  trusted: { integration: 'i1', requesterAccount: 'u1' },
  params: { recordId: 'TCK-1042' },
};
const KEY = 'k'.repeat(32);
const digest = (m: MaterialParams) => requestDigest(KEY, canonicalMaterialParams(m)).toString('hex');

describe('canonical Material Parameters and keyed digest (DES-D1)', () => {
  it('is invariant under field order and duplicates', () => {
    expect(digest({ ...base, fields: ['ticket_id', 'subject', 'subject'] })).toBe(digest(base));
  });
  it('is invariant under object key order of params', () => {
    const a = digest({ ...base, params: { a: '1', b: '2' } });
    const b = digest({ ...base, params: { b: '2', a: '1' } });
    expect(a).toBe(b);
  });
  it('normalizes unicode (NFC) and currency case', () => {
    expect(digest({ ...base, declaredPurpose: 'cafe\u0301' })).toBe(digest({ ...base, declaredPurpose: 'caf\u00e9' }));
    expect(digest({ ...base, params: { currency: 'gbp' } })).toBe(digest({ ...base, params: { currency: 'GBP' } }));
  });
  it('excluded context never reaches the digest: the type has no slot for it', () => {
    const keys = Object.keys(JSON.parse(canonicalMaterialParams(base)));
    for (const forbidden of ['sessionReference', 'timestamp', 'correlationId', 'idempotencyKey', 'token', 'ip', 'userAgent']) {
      expect(keys).not.toContain(forbidden);
    }
  });
  it('property: any change to an included field changes the digest', () => {
    const variants: ((m: MaterialParams) => MaterialParams)[] = [
      (m) => ({ ...m, agent: m.agent + 'x' }),
      (m) => ({ ...m, agentVersion: m.agentVersion + 'x' }),
      (m) => ({ ...m, resource: m.resource + 'x' }),
      (m) => ({ ...m, resourceVersion: m.resourceVersion + 'x' }),
      (m) => ({ ...m, operation: m.operation + 'x' }),
      (m) => ({ ...m, fields: [...m.fields, 'extra'] }),
      (m) => ({ ...m, declaredPurpose: m.declaredPurpose + 'x' }),
      (m) => ({ ...m, environment: 'STAGING' }),
      (m) => ({ ...m, trusted: { ...m.trusted, requesterAccount: 'u2' } }),
      (m) => ({ ...m, trusted: { ...m.trusted, integration: 'i2' } }),
      (m) => ({ ...m, params: { ...m.params, amountMinor: '1250' } }),
    ];
    fc.assert(
      fc.property(fc.constantFrom(...variants), (change) => digest(change(base)) !== digest(base)),
      { numRuns: 50 },
    );
  });
  it('different keys give different digests; comparison is constant-time safe', () => {
    const c = canonicalMaterialParams(base);
    const a = requestDigest('key-one-key-one-key-one-key-one', c);
    const b = requestDigest('key-two-key-two-key-two-key-two', c);
    expect(digestsEqual(a, a)).toBe(true);
    expect(digestsEqual(a, b)).toBe(false);
    expect(digestsEqual(a, Buffer.alloc(3))).toBe(false);
  });
});

describe('uuidv7', () => {
  it('has version 7, variant bits, and sorts by time', () => {
    const a = uuidv7(1_000_000_000_000);
    const b = uuidv7(1_000_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});
