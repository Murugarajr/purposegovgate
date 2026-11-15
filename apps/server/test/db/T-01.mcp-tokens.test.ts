import { MCP_TOKEN_MAX_DAYS, READ_SCOPES, type ReadScope } from '@pgg/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { McpTokenError, issueMcpToken, listMcpTokens, parseScopes, revokeMcpToken } from '../../src/mcp-tokens';
import { sha256Hex } from '../../src/security/hash';
import { startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { TEST_DB_NAME } from './test-target';
// T-01 (task 23, R22.3, R17.1, design 2.6): MCP read tokens. Issuance is operator-only and stores a hash; every read call re-checks the token, the account and the scope; the wrong credential
// type never works; and no raw token reaches a log, an audit event, a response or the list.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let op: Db;
let now: Date | undefined;
const OPERATOR = 'operator-test';
beforeAll(async () => {
  h = await startHarness({ clock: () => now ?? new Date() });
  k = refundKit(h);
  op = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
});
afterAll(async () => {
  now = undefined;
  await h.owner(`update accounts set active = true, roles = '{"Business Owner"}' where id = '${GOV.acct.business}'; update accounts set roles = '{"Administrator"}', active = true where id = '${GOV.acct.admin}'`);
  await h.owner(`begin; set local session_replication_role = replica; delete from mcp_tokens; commit`);
  await op.destroy();
  await h.close();
});
const issue = (account: string, scopes: ReadScope[] = [...READ_SCOPES], ttlDays?: number) => issueMcpToken(op, { accountId: account, scopes, ttlDays, operatorId: OPERATOR });
const get = (url: string, token?: string | null, headers: Record<string, string> = {}) =>
  h.app.inject({ method: 'GET', url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }).then((r) => ({ status: r.statusCode, text: r.body, json: (() => { try { return JSON.parse(r.body); } catch { return null; } })(), headers: r.headers }));
describe('issuance (operator only): hash stored, plaintext shown once, default 7 days and at most 30', () => {
  it('stores only the SHA-256, a display prefix, the scopes and the expiry; the token and its hash are in no list, audit event or log', async () => {
    const t = await issue(GOV.acct.admin, ['read:agents', 'read:alerts']);
    expect(t.token).toMatch(/^pggr_[A-Za-z0-9_-]{43}$/); // prefix plus 256 random bits, base64url
    const [row] = await h.owner<{ token_hash: string; display_prefix: string; scopes: string[]; created_at: Date; expires_at: Date; created_by_operator: string }>('select * from mcp_tokens where id = $1', [t.id]);
    expect(row!.token_hash).toBe(sha256Hex(t.token));
    expect(row!.display_prefix).toBe(t.token.slice(0, 8));
    expect(row!.scopes).toEqual(['read:agents', 'read:alerts']);
    expect(row!.created_by_operator).toBe(OPERATOR);
    expect(Math.round((row!.expires_at.getTime() - row!.created_at.getTime()) / 86_400_000)).toBe(7); // the default
    const everywhere = JSON.stringify(await h.owner('select * from audit_events where action like \'MCP_TOKEN%\'')) + h.logs.join('\n') + JSON.stringify(await listMcpTokens(op));
    expect(everywhere).not.toContain(t.token);
    expect(everywhere).not.toContain(row!.token_hash);
    const listed = (await listMcpTokens(op)).find((x) => x.id === t.id)!;
    expect(Object.keys(listed).sort()).toEqual(['accountId', 'createdAt', 'displayPrefix', 'expiresAt', 'id', 'lastUsedAt', 'revokedAt', 'scopes']); // never the token or the hash
    const audit = await h.owner<{ payload_summary: any; actor_id: string }>(`select payload_summary, actor_id from audit_events where action = 'MCP_TOKEN_ISSUED' and resource_id = $1`, [t.id]);
    expect(audit[0]).toMatchObject({ actor_id: OPERATOR, payload_summary: { record_id: t.id, account_id: GOV.acct.admin, scopes: ['read:agents', 'read:alerts'] } });
  });
  it('the lifetime is 1 to 30 days; scopes must be the six read scopes; the account must exist and be active; an operator identity is required', async () => {
    const max = await issue(GOV.acct.admin, ['read:agents'], MCP_TOKEN_MAX_DAYS);
    const [r] = await h.owner<{ d: number }>('select round(extract(epoch from (expires_at - created_at)) / 86400)::int as d from mcp_tokens where id = $1', [max.id]);
    expect(r!.d).toBe(30);
    for (const ttl of [0, 31, 1.5, -1]) await expect(issue(GOV.acct.admin, ['read:agents'], ttl)).rejects.toMatchObject({ code: 'BAD_TTL' });
    expect(() => parseScopes('read:agents,write:everything')).toThrow(McpTokenError);
    expect(() => parseScopes('')).toThrow(McpTokenError);
    expect(parseScopes('read:agents, read:scope ,read:agents')).toEqual(['read:agents', 'read:scope']);
    await expect(issue('00000000-0000-4000-8000-00000000dead')).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    await expect(issueMcpToken(op, { accountId: GOV.acct.admin, scopes: ['read:agents'], operatorId: '' })).rejects.toMatchObject({ code: 'OPERATOR_REQUIRED' });
    await h.owner(`update accounts set active = false where id = '${GOV.acct.business}'`);
    await expect(issue(GOV.acct.business)).rejects.toMatchObject({ code: 'ACCOUNT_NOT_ACTIVE' });
    await h.owner(`update accounts set active = true where id = '${GOV.acct.business}'`);
  });
  it('the application role can neither issue nor revoke a token: the web application has no path to create one', async () => {
    await expect(h.db.insertInto('mcp_tokens').values({ id: '00000000-0000-4000-8000-0000000000f0', account_id: GOV.acct.admin, token_hash: 'a'.repeat(64), display_prefix: 'pggr_abc', scopes: ['read:agents'], created_by_operator: 'x', expires_at: new Date(Date.now() + 1000) }).execute()).rejects.toThrow(/permission denied/);
    await expect(h.db.updateTable('mcp_tokens').set({ revoked_at: new Date() }).execute()).rejects.toThrow(/permission denied/);
    // The application role cannot read who issued a token (column privilege), only what it needs to authenticate it.
    await expect(h.db.selectFrom('mcp_tokens').select('created_by_operator').execute()).rejects.toThrow(/permission denied/);
    const routes = h.app.printRoutes({ commonPrefix: false });
    expect(routes).not.toMatch(/mcp[-_]?token/i); // and no route issues one
  });
});
describe('authentication on every call: unexpired, unrevoked, active account, granted scope', () => {
  it('a valid token works; an unknown, malformed, missing, expired, revoked or deactivated-account token gets the SAME 401, and each is recorded without the token', async () => {
    const t = await issue(GOV.acct.admin, ['read:agents']);
    const ok = await get('/api/v1/read/agents', t.token);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.headers['cache-control']).toContain('no-store');
    const bodies = new Set<string>();
    const fail = async (token: string | null, label: string) => {
      const r = await get('/api/v1/read/agents', token);
      expect(r.status, label).toBe(401);
      bodies.add(r.text);
      expect(r.headers['www-authenticate']).toBe('Bearer');
    };
    await fail(null, 'missing');
    await fail('pggr_' + 'A'.repeat(43), 'unknown');
    await fail('not-a-token', 'malformed');
    await fail(t.token.slice(0, -1), 'truncated');
    // expired: server time reaches expires_at (inclusive)
    const [{ expires_at }] = await h.owner<{ expires_at: Date }>('select expires_at from mcp_tokens where id = $1', [t.id]);
    now = new Date(expires_at.getTime() - 1);
    expect((await get('/api/v1/read/agents', t.token)).status).toBe(200);
    now = new Date(expires_at.getTime());
    await fail(t.token, 'expired at the boundary');
    now = undefined;
    // revoked
    const r2 = await issue(GOV.acct.admin, ['read:agents']);
    expect((await get('/api/v1/read/agents', r2.token)).status).toBe(200);
    await revokeMcpToken(op, { tokenId: r2.id, operatorId: OPERATOR, reason: 'test' });
    await fail(r2.token, 'revoked');
    await expect(revokeMcpToken(op, { tokenId: r2.id, operatorId: OPERATOR, reason: 'again' })).rejects.toMatchObject({ code: 'ALREADY_REVOKED' });
    // account deactivated: the token stops working at the next call (enforcement at the server; the string is unchanged)
    const t3 = await issue(GOV.acct.business, ['read:agents']);
    expect((await get('/api/v1/read/agents', t3.token)).status).toBe(200);
    await h.owner(`update accounts set active = false where id = '${GOV.acct.business}'`);
    await fail(t3.token, 'deactivated account');
    await h.owner(`update accounts set active = true where id = '${GOV.acct.business}'`);
    expect(bodies.size).toBe(1); // no hint which condition failed
    expect([...bodies][0]).toBe('{"error":"unauthorized"}');
    const failures = await h.owner<{ payload_summary: any }>(`select payload_summary from audit_events where action = 'READ_API_AUTHENTICATION_FAILED'`);
    const details = new Set(failures.map((f) => f.payload_summary.detail));
    for (const d of ['NOT_BEARER', 'UNKNOWN', 'WRONG_CREDENTIAL_TYPE', 'EXPIRED', 'REVOKED', 'ACCOUNT_INACTIVE']) expect(details, d).toContain(d);
    const everything = JSON.stringify(failures) + h.logs.join('\n');
    for (const secret of [t.token, r2.token, t3.token]) expect(everything).not.toContain(secret);
  });
  it('a token without the scope for a tool gets 403 for that tool and nothing from it; each of the six scopes opens exactly its own route', async () => {
    const t = await issue(GOV.acct.admin, ['read:agents']);
    const routes: [ReadScope, string][] = [
      ['read:agents', '/api/v1/read/agents'],
      ['read:scope', `/api/v1/read/agents/${'00000000-0000-4000-8000-0000000000d1'}/scope`],
      ['read:approvals', '/api/v1/read/approvals/pending'],
      ['read:audit', `/api/v1/read/requests/${'00000000-0000-4000-8000-0000000000aa'}/audit`],
      ['read:alerts', '/api/v1/read/alerts'],
      ['read:explain', `/api/v1/read/decisions/${'00000000-0000-4000-8000-0000000000bb'}/explanation`],
    ];
    for (const [scope, url] of routes) {
      const r = await get(url, t.token);
      if (scope === 'read:agents') expect(r.status).toBe(200);
      else expect(r.status, `${scope} must be refused`).toBe(403);
      const single = await issue(GOV.acct.admin, [scope]);
      const own = await get(url, single.token);
      expect([200, 404], `${scope} with its own scope is let through to the object lookup`).toContain(own.status);
      for (const [other, otherUrl] of routes.filter(([s]) => s !== scope)) expect((await get(otherUrl, single.token)).status, `${scope} must not open ${other}`).toBe(403);
    }
  });
  it('the wrong credential type is refused on the read API, and a token is refused everywhere else', async () => {
    const t = await issue(GOV.acct.admin, [...READ_SCOPES]);
    // A browser session cookie, an integration key and a bare/other scheme do not authenticate here.
    const sess = await k.login('demo-admin');
    expect((await get('/api/v1/read/agents', null, { cookie: sess.cookie })).status).toBe(401);
    expect((await get('/api/v1/read/agents', null, { authorization: `Bearer ${h.secrets.integrationKey}` })).status).toBe(401);
    expect((await get('/api/v1/read/agents', null, { authorization: `Basic ${Buffer.from('a:b').toString('base64')}` })).status).toBe(401);
    expect((await get('/api/v1/read/agents', t.token, { cookie: sess.cookie })).status).toBe(401); // a cookie beside a token is still the wrong credential type
    const wrong = await h.owner<{ payload_summary: any }>(`select payload_summary from audit_events where action = 'READ_API_AUTHENTICATION_FAILED' and payload_summary->>'detail' = 'WRONG_CREDENTIAL_TYPE'`);
    expect(wrong.length).toBeGreaterThanOrEqual(3);
    // The token is not a session, an integration credential or an approver: it opens nothing else.
    for (const url of ['/api/v1/requests', '/api/v1/session', '/api/v1/dashboard', '/api/v1/governance/state', '/api/v1/approval-tasks', '/api/v1/monitoring', '/api/v1/audit']) {
      expect((await get(url, t.token)).status, url).toBe(401);
    }
    const gw = await h.app.inject({ method: 'POST', url: '/gw/v1/actions', headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json' }, payload: '{}' });
    expect(gw.statusCode).toBe(401);
    const decide = await h.app.inject({ method: 'POST', url: '/api/v1/approval-tasks/00000000-0000-4000-8000-0000000000cc/decision', headers: { authorization: `Bearer ${t.token}`, 'content-type': 'application/json', origin: 'http://localhost:4000' }, payload: '{}' });
    expect(decide.statusCode).toBe(401);
  });
  it('only GET exists: every other method on every read route is refused and changes nothing', async () => {
    const t = await issue(GOV.acct.admin, [...READ_SCOPES]);
    const before = JSON.stringify(await h.owner(`select (select count(*) from audit_events where action not like 'READ_API%') a, (select count(*) from decisions) d, (select count(*) from alerts) al, (select count(*) from permissions) p`));
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      for (const url of ['/api/v1/read/agents', '/api/v1/read/alerts', '/api/v1/read/approvals/pending']) {
        const r = await h.app.inject({ method, url, headers: { authorization: `Bearer ${t.token}`, ...(method === 'DELETE' ? {} : { 'content-type': 'application/json' }) }, payload: method === 'DELETE' ? undefined : '{}' });
        expect([404, 405], `${method} ${url}`).toContain(r.statusCode);
      }
    }
    expect(JSON.stringify(await h.owner(`select (select count(*) from audit_events where action not like 'READ_API%') a, (select count(*) from decisions) d, (select count(*) from alerts) al, (select count(*) from permissions) p`))).toBe(before);
  });
});
describe('per-call authorization against the account\'s CURRENT roles (R22.3)', () => {
  it('a Business Owner token sees the approval tasks that account could see in the UI, and a role removed after issuance takes effect on the next call', async () => {
    const pending = await k.submit(); // awaits the Business Owner's approval
    const t = await issue(GOV.acct.business, ['read:approvals']);
    const r = await get('/api/v1/read/approvals/pending', t.token);
    expect(r.status, r.text).toBe(200);
    expect(r.json.tasks.map((x: any) => x.requestId)).toContain(pending.requestId);
    const ui = await k.api('demo-business-owner', 'GET', '/api/v1/approval-tasks');
    expect(r.json.tasks.map((x: any) => x.taskId).sort()).toEqual(ui.json.tasks.map((x: any) => x.taskId).sort().slice(0, 50)); // the same rules as the UI
    // No digest, no parameter values: a read tool can never be used to approve.
    expect(Object.keys(r.json.tasks[0]).sort()).not.toContain('requestDigest');
    expect(Object.keys(r.json.tasks[0]).sort()).not.toContain('parameters');
    expect(r.text).not.toContain(Buffer.from((await k.taskOf(pending.requestId))!.request_digest).toString('hex'));
    await h.owner(`update accounts set roles = '{}' where id = '${GOV.acct.business}'`); // the token is unchanged; the account's roles are not
    const after = await get('/api/v1/read/approvals/pending', t.token);
    expect(after.status).toBe(200);
    expect(after.json.tasks.map((x: any) => x.requestId)).not.toContain(pending.requestId);
    await h.owner(`update accounts set roles = '{"Business Owner"}' where id = '${GOV.acct.business}'`);
  });
  it('the effective access is the token\'s scopes AND the account\'s authorization: an Administrator token with one scope sees only that tool, and a requester token cannot read another person\'s timeline', async () => {
    const mine = await k.submit({ username: 'demo-requester' });
    const reqAccount = (await h.owner<{ id: string }>(`select id from accounts where username = 'demo-requester'`))[0]!.id;
    const t = await issue(reqAccount, ['read:audit', 'read:alerts', 'read:agents']);
    expect((await get(`/api/v1/read/requests/${mine.requestId}/audit`, t.token)).status).toBe(200); // their own
    expect((await get('/api/v1/read/agents', t.token)).json.agents).toEqual([]); // a plain requester sees no inventory object
    const al = await get('/api/v1/read/alerts', t.token);
    expect(al.json.alerts).toMatchObject({ total: 0, items: [] });
    // someone else's request: the same answer as for a request that does not exist
    const other = await k.submit({ username: 'demo-admin' });
    const nope = await get(`/api/v1/read/requests/${other.requestId}/audit`, t.token);
    expect(nope.status).toBe(404);
    const missing = await get('/api/v1/read/requests/00000000-0000-4000-8000-0000000000ee/audit', t.token);
    expect(missing.text).toBe(nope.text);
  });
  it('a token is mapped to ONE account and its use updates last_used_at at most once a minute', async () => {
    const t = await issue(GOV.acct.admin, ['read:agents']);
    expect((await h.owner<{ last_used_at: Date | null }>('select last_used_at from mcp_tokens where id = $1', [t.id]))[0]!.last_used_at).toBeNull();
    await get('/api/v1/read/agents', t.token);
    const first = (await h.owner<{ last_used_at: Date }>('select last_used_at from mcp_tokens where id = $1', [t.id]))[0]!.last_used_at;
    expect(first).toBeTruthy();
    await get('/api/v1/read/agents', t.token);
    expect((await h.owner<{ last_used_at: Date }>('select last_used_at from mcp_tokens where id = $1', [t.id]))[0]!.last_used_at.toISOString()).toBe(first.toISOString());
  });
});
