import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
// While the heartbeat is fenced: every state-changing request (login and logout included) gets 503 server_fenced with
// Retry-After: 5, after the existing origin, content-type and authentication checks; reads and /healthz are unchanged.
const ORIGIN = 'http://localhost:4000';
let fenced = true;
let h: Harness;
beforeAll(async () => {
  h = await startHarness({ isFenced: () => fenced });
});
afterAll(async () => {
  await h.close();
});
const sessions = async () => Number((await h.owner<{ n: string }>('select count(*) n from sessions'))[0]!.n);
const loginAs = (username: string, origin = ORIGIN) =>
  h.app.inject({
    method: 'POST',
    url: '/api/v1/login',
    headers: { origin, 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password: h.secrets.passwords[username] ?? 'x' }),
  });

describe('fenced server: request handling', () => {
  it('login and logout get 503 server_fenced with Retry-After: 5, and no session is written', async () => {
    fenced = true;
    const before = await sessions();
    const login = await loginAs('demo-reviewer');
    expect(login.statusCode).toBe(503);
    expect(JSON.parse(login.body)).toEqual({ error: 'server_fenced' });
    expect(login.headers['retry-after']).toBe('5');
    const logout = await h.app.inject({ method: 'POST', url: '/api/v1/logout', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: '{}' });
    expect(logout.statusCode).toBe(503);
    expect(JSON.parse(logout.body)).toEqual({ error: 'server_fenced' });
    expect(await sessions()).toBe(before);
  });
  it('the existing checks still come first: a foreign origin gets 403, a non-JSON body gets 415', async () => {
    fenced = true;
    expect((await loginAs('demo-reviewer', 'https://elsewhere.invalid')).statusCode).toBe(403);
    const notJson = await h.app.inject({ method: 'POST', url: '/api/v1/login', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, payload: 'x' });
    expect(notJson.statusCode).toBe(415);
  });
  it('reads and /healthz are unchanged: GET /api/v1/session answers normally and /healthz is 200', async () => {
    fenced = true;
    const session = await h.app.inject({ method: 'GET', url: '/api/v1/session' });
    expect(session.statusCode).toBe(401); // no cookie: the normal answer, not 503
    const health = await h.app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true });
  });
  it('the Gateway: an unauthenticated call still gets the audited 401; an authenticated state-changing call gets 503', async () => {
    fenced = true;
    const anon = await h.post(h.body(), { key: null });
    expect(anon.status).toBe(401);
    expect(anon.json).toEqual({ error: 'unauthorized' });
    const authed = await h.post(h.body(), { ref: await h.ref() });
    expect(authed.status).toBe(503);
    expect(authed.json).toEqual({ error: 'server_fenced' });
    expect(authed.headers['retry-after']).toBe('5');
  });
  it('when not fenced, the same requests behave as before', async () => {
    fenced = false;
    const login = await loginAs('demo-reviewer');
    expect(login.statusCode).toBe(200);
    const authed = await h.post(h.body(), { ref: await h.ref() });
    expect(authed.status).not.toBe(503);
  });
  it('the fenced answers left nothing sensitive in the logs', async () => {
    const text = h.logs.join('\n');
    for (const needle of [h.secrets.passwords['demo-reviewer']!, h.secrets.integrationKey, '127.0.0.1', 'pgg_session']) {
      expect(text.includes(needle), 'a sensitive value appeared in the logs').toBe(false);
    }
  });
});
