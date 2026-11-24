import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLoginThrottle } from '../../src/security/login-throttle';
import { startHarness, type Harness } from './harness';
// L1 remediation through the real login route: ten failures are evaluated, then one attempt per slot, with the existing 429
// body and a short Retry-After; a correct password signs in after the wait. A 2 s slot keeps the test short (production: 30 s).
// Passwords come from the harness's per-run secrets and are never printed.
const ORIGIN = 'http://localhost:4000';
const SLOT_MS = 2_000;
let h: Harness;
beforeAll(async () => {
  h = await startHarness({ loginThrottle: createLoginThrottle({ slotMs: SLOT_MS }) });
});
afterAll(async () => {
  await h.close();
});
async function login(username: string, password: string) {
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/login',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  return { status: res.statusCode, body: res.body, retryAfter: res.headers['retry-after'], setCookie: String(res.headers['set-cookie'] ?? '') };
}
const wrong = 'not-the-password';

describe('L1 login throttling through POST /api/v1/login', () => {
  it('ten wrong passwords give 401; the eleventh gets the existing 429 body with a short Retry-After; the correct password signs in after the wait', async () => {
    for (let i = 0; i < 10; i += 1) {
      const r = await login('demo-auditor', wrong);
      expect(r.status).toBe(401);
      expect(JSON.parse(r.body)).toEqual({ error: 'invalid_credentials' });
    }
    const throttled = await login('demo-auditor', h.secrets.passwords['demo-auditor']!);
    expect(throttled.status).toBe(429); // a correct password is not evaluated before the slot
    expect(JSON.parse(throttled.body)).toEqual({ error: 'too_many_attempts' });
    expect(Number(throttled.retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(throttled.retryAfter)).toBeLessThanOrEqual(SLOT_MS / 1000);
    await new Promise((r) => setTimeout(r, SLOT_MS + 200));
    const ok = await login('demo-auditor', h.secrets.passwords['demo-auditor']!);
    expect(ok.status).toBe(200);
    expect(ok.setCookie).toMatch(/HttpOnly/i);
  });
  it('an unknown username gets the same statuses (no account-existence signal)', async () => {
    for (let i = 0; i < 10; i += 1) expect((await login('no-such-account', wrong)).status).toBe(401);
    const r = await login('no-such-account', wrong);
    expect(r.status).toBe(429);
    expect(JSON.parse(r.body)).toEqual({ error: 'too_many_attempts' });
  });
  it('twenty parallel wrong attempts: at most ten are evaluated, the rest get 429', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => login('demo-legal-owner', wrong)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
    expect(statuses.filter((s) => s === 401).length + statuses.filter((s) => s === 429).length).toBe(20);
  });
  it('the logs hold no username, password, client address, cookie or session value from these attempts', async () => {
    const text = h.logs.join('\n');
    for (const needle of ['demo-auditor', 'demo-legal-owner', 'no-such-account', wrong, h.secrets.passwords['demo-auditor']!, '127.0.0.1', '__Host-', 'pgg_session', 'csrf']) {
      expect(text.includes(needle), 'a sensitive value appeared in the logs').toBe(false);
    }
  });
});
