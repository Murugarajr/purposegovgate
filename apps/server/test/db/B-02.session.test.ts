import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';

const ORIGIN = 'http://localhost:4000';
let dev: Harness; // development cookie mode (the documented localhost exception)
let prod: Harness; // production cookie mode: __Host- prefix and Secure
beforeAll(async () => {
  dev = await startHarness();
  prod = await startHarness({}, { secureCookies: true, cookieName: '__Host-pgg_session' });
});
afterAll(async () => {
  await dev.close();
  await prod.close();
});

const json = { 'content-type': 'application/json' };
async function login(h: Harness, username = 'demo-requester', password = h.secrets.passwords[username]!, cookie?: string) {
  const res = await h.app.inject({
    method: 'POST', url: '/api/v1/login',
    headers: { origin: ORIGIN, ...json, ...(cookie ? { cookie } : {}) },
    payload: JSON.stringify({ username, password }),
  });
  const setCookie = String(res.headers['set-cookie'] ?? '');
  return { res, setCookie, cookie: setCookie.split(';')[0] ?? '', body: res.statusCode === 200 ? JSON.parse(res.body) : null };
}
const sessionCount = async (h: Harness) => Number((await h.owner<{ n: string }>('select count(*) n from sessions'))[0]!.n);

describe('B-02 session cookie attributes', () => {
  it('production mode: __Host- prefix, HttpOnly, Secure, SameSite=Strict, Path=/, no Domain', async () => {
    const { setCookie, res } = await login(prod);
    expect(res.statusCode).toBe(200);
    expect(setCookie).toMatch(/^__Host-pgg_session=/);
    expect(setCookie).toMatch(/;\s*HttpOnly/i);
    expect(setCookie).toMatch(/;\s*Secure/i);
    expect(setCookie).toMatch(/;\s*SameSite=Strict/i);
    expect(setCookie).toMatch(/;\s*Path=\//i);
    expect(setCookie).not.toMatch(/Domain=/i);
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('development mode: HttpOnly and SameSite=Strict, and no Secure only because it is the localhost exception', async () => {
    const { setCookie } = await login(dev);
    expect(setCookie).toMatch(/^pgg_session=/);
    expect(setCookie).toMatch(/;\s*HttpOnly/i);
    expect(setCookie).toMatch(/;\s*SameSite=Strict/i);
    expect(setCookie).not.toMatch(/Secure/i);
  });

  it('the production configuration loader refuses insecure cookies or non-HTTPS origins', async () => {
    const { loadConfig } = await import('../../src/config/env');
    const env = {
      NODE_ENV: 'production', AGENT_INBOUND_KEY: 'a'.repeat(32), DIGEST_KEY: 'b'.repeat(32), SESSION_SECRET: 'c'.repeat(32), REQUESTER_HANDLE_SECRET: 'd'.repeat(32),
      PGG_APP_PASSWORD: 'x', PUBLIC_ORIGINS: 'http://example.test',
    };
    expect(() => loadConfig(env)).toThrow(/HTTPS/);
    expect(loadConfig({ ...env, PUBLIC_ORIGINS: 'https://example.test' }).cookieName).toBe('__Host-pgg_session');
  });

  it('the session id is stored only as an HMAC, never as the cookie value', async () => {
    const { cookie } = await login(dev);
    const value = cookie.split('=')[1]!;
    const rows = await dev.owner<{ id_hash: string }>('select id_hash from sessions');
    expect(rows.some((r) => r.id_hash === value)).toBe(false);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.id_hash))).toBe(true);
  });

  it('responses carry CSP and nosniff headers and are not cacheable', async () => {
    const res = await dev.app.inject({ method: 'GET', url: '/api/v1/session' });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('no-store');
  });
});

describe('B-02 login behaviour', () => {
  it('bad password and unknown user give the same 401 body', async () => {
    const bad = await login(dev, 'demo-requester', 'wrong-password-123');
    const unknown = await login(dev, 'nobody-here', 'wrong-password-123');
    expect(bad.res.statusCode).toBe(401);
    expect(unknown.res.statusCode).toBe(401);
    expect(bad.res.body).toBe(unknown.res.body);
  });

  it('login rotates the session: a pre-login cookie is invalidated', async () => {
    const first = await login(dev);
    const second = await login(dev, 'demo-requester', dev.secrets.passwords['demo-requester']!, first.cookie);
    expect(second.res.statusCode).toBe(200);
    expect(second.cookie).not.toBe(first.cookie);
    const old = await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: first.cookie } });
    expect(old.statusCode).toBe(401);
  });

  it('repeated failures are rate limited with 429', async () => {
    const results: number[] = [];
    for (let i = 0; i < 12; i++) results.push((await login(dev, 'demo-auditor', `wrong-password-${i}`)).res.statusCode);
    expect(results.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(results.at(-1)).toBe(429);
  });

  it('a session response never includes the password hash', async () => {
    const { res } = await login(dev);
    expect(res.body).not.toMatch(/argon2|password/i);
  });
});

describe('B-02 CSRF, Origin and content type', () => {
  it('rejects a state-changing request with no, wrong, or foreign-session CSRF token, changing nothing', async () => {
    const { cookie, body } = await login(dev);
    const other = await login(dev, 'demo-reviewer');
    const before = await sessionCount(dev);
    for (const headers of [
      {},
      { 'x-csrf-token': 'wrong-token' },
      { 'x-csrf-token': other.body.csrfToken }, // a valid token that belongs to a different session
    ] as Record<string, string>[]) {
      const res = await dev.app.inject({
        method: 'POST', url: '/api/v1/logout',
        headers: { origin: ORIGIN, ...json, cookie, ...headers }, payload: '{}',
      });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error).toBe('csrf_token_invalid');
    }
    expect(await sessionCount(dev)).toBe(before);
    const still = await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie } });
    expect(still.statusCode).toBe(200);
    expect(JSON.parse(still.body).csrfToken).toBe(body.csrfToken);
  });

  it('rejects a foreign or missing Origin', async () => {
    const { cookie, body } = await login(dev);
    for (const origin of ['http://evil.example', undefined]) {
      const res = await dev.app.inject({
        method: 'POST', url: '/api/v1/logout',
        headers: { ...(origin ? { origin } : {}), ...json, cookie, 'x-csrf-token': body.csrfToken }, payload: '{}',
      });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error).toBe('origin_not_allowed');
    }
    expect((await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie } })).statusCode).toBe(200);
  });

  it('rejects a non-JSON content type', async () => {
    const { cookie, body } = await login(dev);
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await dev.app.inject({
        method: 'POST', url: '/api/v1/logout',
        headers: { origin: ORIGIN, 'content-type': ct, cookie, 'x-csrf-token': body.csrfToken }, payload: 'a=b',
      });
      expect(res.statusCode).toBe(415);
    }
    expect((await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie } })).statusCode).toBe(200);
  });

  it('logout with the correct token deletes the session server-side', async () => {
    const { cookie, body } = await login(dev);
    const res = await dev.app.inject({
      method: 'POST', url: '/api/v1/logout', headers: { origin: ORIGIN, ...json, cookie, 'x-csrf-token': body.csrfToken }, payload: '{}',
    });
    expect(res.statusCode).toBe(200);
    expect((await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie } })).statusCode).toBe(401);
  });

  it('an unauthenticated request to a protected route is 401', async () => {
    for (const url of ['/api/v1/session', '/api/v1/requests']) {
      expect((await dev.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
  });
});

describe('B-02 session lifetime', () => {
  it('idle and absolute timeouts end the session', async () => {
    const idle = await login(dev);
    await dev.owner(`update sessions set last_seen_at = now() - interval '31 minutes' where account_id = (select id from accounts where username = 'demo-requester') and id_hash = $1`, [
      (await import('../../src/security/hash')).hmacHex(dev.secrets.sessionSecret, idle.cookie.split('=')[1]!),
    ]);
    expect((await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: idle.cookie } })).statusCode).toBe(401);

    const abs = await login(dev, 'demo-reviewer');
    await dev.owner(`update sessions set created_at = now() - interval '9 hours' where id_hash = $1`, [
      (await import('../../src/security/hash')).hmacHex(dev.secrets.sessionSecret, abs.cookie.split('=')[1]!),
    ]);
    expect((await dev.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: abs.cookie } })).statusCode).toBe(401);
  });
});

describe('demo chat relay never exposes the Requester Session Reference to the browser', () => {
  it('issues the reference server-side, sends it only to the agent, and returns none to the browser', async () => {
    const seen: { url: string; auth: string | null; body: any }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: (init.headers as Record<string, string>).authorization ?? null, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ reply: 'ok', requestRef: seen.at(-1)!.body.requester_session_reference }), { status: 200 });
    }) as unknown as typeof fetch;
    const h = await startHarness({ fetchImpl });
    try {
      const { cookie, body } = await login(h);
      const withoutCsrf = await h.app.inject({
        method: 'POST', url: '/api/v1/demo/chat', headers: { origin: ORIGIN, ...json, cookie }, payload: JSON.stringify({ message: 'hi' }),
      });
      expect(withoutCsrf.statusCode).toBe(403);
      expect(seen).toHaveLength(0);
      const res = await h.app.inject({
        method: 'POST', url: '/api/v1/demo/chat',
        headers: { origin: ORIGIN, ...json, cookie, 'x-csrf-token': body.csrfToken }, payload: JSON.stringify({ message: 'hi' }),
      });
      expect(res.statusCode).toBe(200);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.auth).toBe(`Bearer ${h.secrets.agentInboundKey}`);
      expect(seen[0]!.body.requester_session_reference).toMatch(/^pgg_rsr_/);
      expect(res.body).not.toContain(seen[0]!.body.requester_session_reference);
      expect(res.body).not.toContain(h.secrets.agentInboundKey);
      expect(res.body).not.toContain(h.secrets.integrationKey);
    } finally {
      await h.close();
    }
  });
});

describe('requester handle on the internal hop (S2, task 12.1)', () => {
  it('is derived server-side from generation, integration and account, differs per account, survives a refreshed session, and never reaches the browser', async () => {
    const { requesterHandle } = await import('../../src/security/handle');
    const relayed: { handle: string; ref: string }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      relayed.push({ handle: body.requester_handle, ref: body.requester_session_reference });
      // A misbehaving agent that echoes everything it was given: the server must still not pass it on.
      return new Response(JSON.stringify({ reply: 'ok', echo: { requester_handle: body.requester_handle, handle: body.requester_handle }, requester_handle: body.requester_handle }), { status: 200 });
    }) as unknown as typeof fetch;
    const h = await startHarness({ fetchImpl });
    try {
      const chat = async (username: string) => {
        const { cookie, body } = await login(h, username);
        const res = await h.app.inject({ method: 'POST', url: '/api/v1/demo/chat', headers: { origin: ORIGIN, ...json, cookie, 'x-csrf-token': body.csrfToken }, payload: JSON.stringify({ message: 'hi' }) });
        expect(res.statusCode).toBe(200);
        return res.body;
      };
      const body1 = await chat('demo-requester');
      const body2 = await chat('demo-requester'); // a refreshed session: a new login, a new reference
      const bodyAdmin = await chat('demo-admin');
      const acct = async (u: string) => (await h.owner<{ id: string }>('select id from accounts where username = $1', [u]))[0]!.id;
      const expected = (id: string) => requesterHandle(h.secrets.handleSecret, { generation: h.generation, integrationId: '00000000-0000-4000-8000-0000000000e1', accountId: id });

      expect(relayed[0]!.handle).toBe(expected(await acct('demo-requester')));
      expect(relayed[1]!.handle).toBe(relayed[0]!.handle); // same account, same handle, even though the reference changed
      expect(relayed[1]!.ref).not.toBe(relayed[0]!.ref);
      expect(relayed[2]!.handle).toBe(expected(await acct('demo-admin')));
      expect(relayed[2]!.handle).not.toBe(relayed[0]!.handle);
      for (const text of [body1, body2, bodyAdmin]) {
        for (const secret of relayed.flatMap((r) => [r.handle, r.ref])) expect(text).not.toContain(secret);
        expect(text).not.toMatch(/requester_handle|"handle"/);
      }
      expect(h.logs.join('\n')).not.toContain(relayed[0]!.handle);
      expect(JSON.stringify(h.config)).not.toContain(relayed[0]!.handle);
    } finally {
      await h.close();
    }
  });
});
