import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOLS } from '../../../mcp/src/tools';
import { READ_SCOPES } from '@pgg/core';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { issueMcpToken } from '../../src/mcp-tokens';
import { startHarness, type Harness } from './harness';
import { GOV } from './refund-kit';
import { TEST_DB_NAME } from './test-target';
// O-03 (task 23, R29.5, R22.2, R16.1): the route table has no reset, maintenance or audit-mutation routes, every read route is GET, and the MCP tools are exactly the GET routes they name,
// each behind its own scope. A new mutating route cannot appear without this test (and the allowlist in it) being changed on purpose.
let h: Harness;
let op: Db;
beforeAll(async () => {
  h = await startHarness();
  op = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
});
afterAll(async () => {
  await h.owner(`begin; set local session_replication_role = replica; delete from mcp_tokens; commit`);
  await op.destroy();
  await h.close();
});
interface Route {
  path: string;
  methods: string[];
}
/** Every registered route, as Fastify recorded it when it was registered (HEAD, which Fastify adds for each GET, is folded into GET). */
function routes(): Route[] {
  const out = new Map<string, Set<string>>();
  for (const r of h.app.registeredRoutes()) {
    const set = out.get(r.url) ?? new Set<string>();
    set.add(r.method);
    out.set(r.url, set);
  }
  return [...out.entries()].map(([path, methods]) => ({ path, methods: [...methods] }));
}
const isWrite = (r: Route) => r.methods.some((m) => !['GET', 'HEAD', 'OPTIONS'].includes(m));
describe('O-03: the route table', () => {
  it('has routes at all (the parse works) and none for reset, maintenance, teardown, drain or migration, under any method', () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(30);
    expect(all.some((r) => r.path === '/gw/v1/actions' && r.methods.includes('POST'))).toBe(true);
    const bad = all.filter((r) => /reset|maintenance|teardown|drain|migrat|truncate|environment/i.test(r.path));
    expect(bad).toEqual([]);
  });
  it('has no route that changes or deletes an Audit Event: the audit routes are GET only, and nothing mutating mentions audit', () => {
    const all = routes();
    expect(all.filter((r) => /audit/i.test(r.path) && isWrite(r))).toEqual([]);
    expect(all.some((r) => r.path === '/api/v1/audit' && r.methods.includes('GET'))).toBe(true);
    expect(all.filter((r) => /\/(events?|audit-events?)\b/i.test(r.path) && isWrite(r))).toEqual([]);
  });
  it('every /api/v1/read route is GET only, and there is nothing else under it', () => {
    const read = routes().filter((r) => r.path.startsWith('/api/v1/read'));
    expect(read.map((r) => r.path).sort()).toEqual([
      '/api/v1/read/agents', '/api/v1/read/agents/:id/scope', '/api/v1/read/alerts', '/api/v1/read/approvals/pending', '/api/v1/read/decisions/:id/explanation', '/api/v1/read/requests/:id/audit',
    ]);
    for (const r of read) expect(r.methods.filter((m) => m !== 'GET' && m !== 'HEAD'), r.path).toEqual([]);
  });
  it('the state-changing routes are exactly the known ones: a new one fails here until it is added on purpose', () => {
    const writes = routes().filter(isWrite).map((r) => r.path).sort();
    const known = [
      '/api/v1/login', '/api/v1/logout', '/api/v1/demo/chat', '/api/v1/approval-tasks/:id/decision', '/api/v1/requests/:id/export', '/api/v1/requests/:id/release',
      '/api/v1/alerts/:id/status', '/api/v1/monitoring/config',
      '/api/v1/governance/suspensions', '/api/v1/governance/suspensions/:id/resume', '/api/v1/governance/suspension-requests', '/api/v1/governance/suspension-requests/:id/withdraw',
      '/api/v1/governance/suspension-requests/:id/decision', '/api/v1/governance/owners', '/api/v1/governance/permissions/revoke', '/api/v1/governance/config/apply', '/api/v1/governance/config/diff',
      '/api/v1/governance/integrations', '/api/v1/governance/integrations/:id/retire', '/api/v1/governance/risk-tier-proposals/:id/decision', '/api/v1/governance/blocked/:id/reevaluate',
      '/api/v1/governance/blocked/:id/invalidate',
      '/gw/v1/actions', '/gw/v1/actions/:id/execute', '/gw/v1/actions/:id/release',
    ].sort();
    expect(writes).toEqual(known);
    // Browser writes sit under /api/v1 behind the session, CSRF and Origin rules; the agent's sit under /gw/v1 behind the integration credential. None is reachable with an MCP token (T-01).
  });
});
describe('O-03: the MCP tools are GET-only and each is exactly one registered read route behind its own scope', () => {
  it('the tool list is the six approved names', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual(['explain_decision', 'get_agent_scope', 'get_pending_approvals', 'get_request_audit_timeline', 'list_agents', 'list_alerts_and_violations']);
    expect(new Set(TOOLS.map((t) => t.scope)).size).toBe(6);
    expect(TOOLS.every((t) => (READ_SCOPES as readonly string[]).includes(t.scope))).toBe(true);
  });
  it('each tool path matches a registered GET route, and the route enforces the tool\'s scope (a token with only that scope reaches it, one without it is refused)', async () => {
    const reg = routes().filter((r) => r.path.startsWith('/api/v1/read'));
    const sample = { agent_id: '00000000-0000-4000-8000-0000000000d1', request_id: '00000000-0000-4000-8000-0000000000aa', decision_id: '00000000-0000-4000-8000-0000000000bb' };
    const withAll = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    for (const t of TOOLS) {
      const p = t.path(sample);
      const template = reg.find((r) => new RegExp(`^${r.path.replace(/:[a-z]+/g, '[^/]+')}$`).test(p));
      expect(template, `${t.name} -> ${p}`).toBeTruthy();
      expect(template!.methods.includes('GET')).toBe(true);
      const only = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: [t.scope], operatorId: 'operator-test' });
      const others = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: READ_SCOPES.filter((s) => s !== t.scope), operatorId: 'operator-test' });
      const call = (token: string) => h.app.inject({ method: 'GET', url: p, headers: { authorization: `Bearer ${token}` } }).then((r) => r.statusCode);
      expect([200, 404], `${t.name} with its own scope`).toContain(await call(only.token));
      expect(await call(others.token), `${t.name} without its scope`).toBe(403);
      expect([200, 404]).toContain(await call(withAll.token));
    }
  });
});
