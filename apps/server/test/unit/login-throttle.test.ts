import { describe, expect, it } from 'vitest';
import { LOGIN_MAX_RECORDS, LOGIN_MEMORY_MS, LOGIN_SLOT_MS, LOGIN_THRESHOLD, createLoginThrottle, type LoginThrottle } from '../../src/security/login-throttle';
// L1 remediation: bounded, expiring failure records and one evaluation per 30 s slot at or over the threshold. Keys here are
// neutral placeholders, never a real username or address.
const A = 'user-a|peer-1';
const B = 'user-b|peer-1';

function evaluate(t: LoginThrottle, key: string, now: number) {
  const a = t.admit(key, now);
  if (a.kind !== 'evaluate') throw new Error(`expected an evaluation at ${now}`);
  return a.ticket;
}
function failTimes(t: LoginThrottle, key: string, n: number, now = 0) {
  for (let i = 0; i < n; i += 1) t.settle(evaluate(t, key, now), 'failure', now);
}

describe('login throttle (L1)', () => {
  it('uses the approved values: threshold 10, memory 5 minutes, slot 30 s, at most 20,000 records', () => {
    expect([LOGIN_THRESHOLD, LOGIN_MEMORY_MS, LOGIN_SLOT_MS, LOGIN_MAX_RECORDS]).toEqual([10, 300_000, 30_000, 20_000]);
  });

  it('ten failures are evaluated; the eleventh attempt is throttled with a Retry-After of at most 30 s', () => {
    const t = createLoginThrottle();
    failTimes(t, A, 10, 1_000);
    const a = t.admit(A, 1_000);
    expect(a).toEqual({ kind: 'throttled', retryAfterSeconds: 30 });
    const later = t.admit(A, 20_500);
    expect(later.kind).toBe('throttled');
    if (later.kind === 'throttled') expect(later.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    if (later.kind === 'throttled') expect(later.retryAfterSeconds).toBeLessThanOrEqual(30);
  });

  it('a correct password is evaluated at the next slot and clears the record', () => {
    const t = createLoginThrottle();
    failTimes(t, A, 10, 0);
    expect(t.admit(A, 29_999).kind).toBe('throttled');
    const ticket = evaluate(t, A, 30_000);
    expect(t.admit(A, 30_001).kind).toBe('throttled'); // one evaluation per slot
    t.settle(ticket, 'success', 30_002);
    expect(t.size()).toBe(0);
    expect(t.admit(A, 30_003).kind).toBe('evaluate');
  });

  it('a wrong password at the slot keeps the cadence at one evaluation per 30 s', () => {
    const t = createLoginThrottle();
    failTimes(t, A, 10, 0);
    t.settle(evaluate(t, A, 30_000), 'failure', 30_100);
    expect(t.admit(A, 59_999).kind).toBe('throttled');
    expect(t.admit(A, 60_000).kind).toBe('evaluate');
  });

  it('a record is forgotten 5 minutes after its LAST failure, and not before', () => {
    const t = createLoginThrottle();
    failTimes(t, A, 3, 0);
    t.settle(evaluate(t, A, 100_000), 'failure', 100_000);
    t.admit(B, 100_000 + LOGIN_MEMORY_MS - 1); // any admit prunes
    expect(t.size()).toBeGreaterThanOrEqual(1);
    t.admit(B, 100_000 + LOGIN_MEMORY_MS);
    // A is gone: ten fresh failures are evaluated again before throttling
    failTimes(t, A, 10, 100_000 + LOGIN_MEMORY_MS);
    expect(t.admit(A, 100_000 + LOGIN_MEMORY_MS).kind).toBe('throttled');
  });

  it('over an hour of one wrong attempt per second, at most 10 + 120 are evaluated (the long-run ceiling is unchanged)', () => {
    const t = createLoginThrottle();
    let evaluated = 0;
    for (let s = 0; s < 3600; s += 1) {
      const a = t.admit(A, s * 1000);
      if (a.kind === 'evaluate') {
        evaluated += 1;
        t.settle(a.ticket, 'failure', s * 1000);
      }
    }
    expect(evaluated).toBeLessThanOrEqual(130);
    expect(evaluated).toBeGreaterThan(10);
  });

  it('bounded memory: never more records than the cap; the oldest below-threshold record goes first', () => {
    const t = createLoginThrottle({ maxRecords: 5 });
    for (let i = 0; i < 20; i += 1) failTimes(t, `user-${i}|peer-1`, 1, i);
    expect(t.size()).toBeLessThanOrEqual(5);
    // the newest keys are still remembered, the oldest were removed
    failTimes(t, 'user-19|peer-1', 9, 100);
    expect(t.admit('user-19|peer-1', 100).kind).toBe('throttled');
  });

  it('at-or-over-threshold records are never removed early; when all are, new keys share the overflow record', () => {
    const notices: { records: number; overflowAdmissions: number }[] = [];
    const t = createLoginThrottle({ maxRecords: 4, threshold: 2, onOverflow: (c) => notices.push(c) });
    for (const k of ['k1|p', 'k2|p', 'k3|p']) failTimes(t, k, 2, 0);
    for (const k of ['k1|p', 'k2|p', 'k3|p']) expect(t.admit(k, 1).kind).toBe('throttled');
    failTimes(t, 'n1|p', 2, 2); // goes to the overflow record
    expect(t.size()).toBeLessThanOrEqual(4);
    for (const k of ['k1|p', 'k2|p', 'k3|p']) expect(t.admit(k, 3).kind).toBe('throttled'); // still held
    expect(t.admit('n2|p', 3).kind).toBe('throttled'); // the shared overflow record is over its threshold
    expect(notices.length).toBe(1); // at most once per minute
    expect(Object.keys(notices[0]!).sort()).toEqual(['overflowAdmissions', 'records']);
    expect(notices.every((n) => Number.isInteger(n.records) && Number.isInteger(n.overflowAdmissions))).toBe(true);
  });

  it('attempts in progress count toward the threshold: 20 parallel attempts give at most 10 evaluations', () => {
    const t = createLoginThrottle();
    const results = Array.from({ length: 20 }, () => t.admit(A, 0));
    expect(results.filter((r) => r.kind === 'evaluate')).toHaveLength(10);
    expect(results.filter((r) => r.kind === 'throttled')).toHaveLength(10);
    expect(results.every((r) => r.kind === 'evaluate' || r.retryAfterSeconds === 30)).toBe(true);
  });

  it('an aborted evaluation is not a failure, and settling a ticket twice counts once', () => {
    const t = createLoginThrottle();
    t.settle(evaluate(t, A, 0), 'aborted', 0);
    expect(t.size()).toBe(0);
    const ticket = evaluate(t, A, 0);
    t.settle(ticket, 'failure', 0);
    t.settle(ticket, 'failure', 0);
    failTimes(t, A, 9, 0); // 1 + 9 = 10 failures in all
    expect(t.admit(A, 0).kind).toBe('throttled');
  });

  it('keys are independent: one account being throttled does not affect another', () => {
    const t = createLoginThrottle();
    failTimes(t, A, 10, 0);
    expect(t.admit(A, 0).kind).toBe('throttled');
    expect(t.admit(B, 0).kind).toBe('evaluate');
  });
});
