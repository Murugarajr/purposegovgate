import { READ_SCOPES } from '@pgg/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { issueMcpToken } from '../../src/mcp-tokens';
import { hashPassword } from '../../src/security/passwords';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { at, monitorKit, setVirtualYear } from './monitor-kit';
setVirtualYear(2034); // this file's own virtual year
import { GOV, refundKit } from './refund-kit';
import { TEST_DB_NAME } from './test-target';
// V-02 (D6): ONE definition of what a person may see, used by every list, count, search, pagination total and object read, in the UI views and in the read API. A second use case with its own
// Agent, owner, dataset, request, denial and Alert is added, and every kind of viewer is checked against what the database itself says they may see.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let mk: ReturnType<typeof monitorKit>;
let op: Db;
const U2 = '00000000-0000-4000-8000-0000000000c2';
const A2 = '00000000-0000-4000-8000-0000000000d2';
const D2 = '00000000-0000-4000-8000-0000000000fa';
const D3 = '00000000-0000-4000-8000-0000000000fb'; // linked to no use case at all
const U2OWNER = '00000000-0000-4000-8000-0000000000b4';
const FLOATING = '00000000-0000-4000-8000-0000000000b5'; // holds the Business Owner ROLE but is assigned to no use case
const U2SEC = '00000000-0000-4000-8000-0000000000b6'; // a Security Owner assigned to the SECOND use case only
const PW = 'Vis!Test-Password-2031';
let u1req: { requestId: string; decisionId: string };
let u2req: { requestId: string; decisionId: string };
let alertU1: string;
let alertU2: string;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  mk = monitorKit(h, k);
  op = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
  const hash = await hashPassword(PW);
  h.secrets.passwords['u2-owner'] = PW;
  h.secrets.passwords['floating-owner'] = PW;
  h.secrets.passwords['u2-security'] = PW;
  await mk.resetMonitor();
  await k.govern(`
    insert into accounts (id, username, display_name, password_hash, roles) values
      ('${U2OWNER}', 'u2-owner', 'Second Use Case Owner (synthetic)', '${hash}', '{"Business Owner"}'),
      ('${FLOATING}', 'floating-owner', 'Unassigned Owner (synthetic)', '${hash}', '{"Business Owner"}'),
      ('${U2SEC}', 'u2-security', 'Second Use Case Security Owner (synthetic)', '${hash}', '{"Security Owner"}') on conflict do nothing;
    insert into use_cases (id, name, description, intended_purpose, risk_tier, deployment_environment, status, version) values ('${U2}', 'Second Use Case (synthetic)', 'd', 'p', 'LOW', 'DEV', 'ACTIVE', 1);
    insert into use_case_owners (use_case_id, role, account_id) values ('${U2}', 'BUSINESS_OWNER', '${U2OWNER}'), ('${U2}', 'SECURITY_OWNER', '${U2SEC}');
    insert into agents (id, name, version, description, environment, approved_purpose, use_case_id, owner_account_id, status) values ('${A2}', 'SecondAgent v1.0', '1.0.0', 'd', 'DEV', 'p', '${U2}', '${U2OWNER}', 'ACTIVE');
    insert into datasets (id, name, version, owner_account_id, classification, description, source_system, approved_purposes, status, fields) values
      ('${D2}', 'second_dataset', '1.0', '${U2OWNER}', 'INTERNAL', 'd', 's', '[]', 'ACTIVE', '[{"name":"a","classification":"INTERNAL"}]'),
      ('${D3}', 'unlinked_dataset', '1.0', '${U2OWNER}', 'INTERNAL', 'd', 's', '[]', 'ACTIVE', '[{"name":"a","classification":"INTERNAL"}]');
    insert into use_case_assets (use_case_id, asset_type, asset_id) values ('${U2}', 'DATASET', '${D2}')`);
  u1req = await mk.denied('HR', at(18, 0));
  u2req = await mk.denied('HR', at(18, 1));
  // The second request belongs to the second Agent and the second owner (the test moves it; the behavior under test is what each viewer then sees).
  await mk.ownerTx(`update action_requests set agent_id = '${A2}', requester_account_id = '${U2OWNER}' where id = '${u2req.requestId}'`);
  await mk.scan(at(18, 2));
  alertU1 = (await mk.alertsOf('MON-OUT-OF-SCOPE-DATA'))[0]?.id ?? '';
  // An Alert on each use case (the first scan raised one for the first Agent; the second request moved before the scan, so it raised one for the second).
  const alerts = await mk.alerts();
  alertU1 = alerts.find((a) => a.agent_id === IDS.agent)?.id ?? '';
  alertU2 = alerts.find((a) => a.agent_id === A2)?.id ?? '';
});
afterAll(async () => {
  await mk.resetMonitor();
  await k.govern(`delete from use_case_assets where use_case_id = '${U2}'; delete from datasets where id in ('${D2}', '${D3}'); delete from agents where id = '${A2}' and not exists (select 1 from action_requests where agent_id = '${A2}');`).catch(() => undefined);
  await h.owner(`begin; set local session_replication_role = replica; update action_requests set agent_id = '${IDS.agent}', requester_account_id = (select id from accounts where username = 'demo-requester') where agent_id = '${A2}'; delete from agents where id = '${A2}'; delete from customer_messages_demo where request_id in ('${u1req.requestId}', '${u2req.requestId}'); delete from use_case_owners where use_case_id = '${U2}'; delete from use_cases where id = '${U2}'; delete from datasets where id in ('${D2}', '${D3}'); delete from accounts where id in ('${U2OWNER}', '${FLOATING}', '${U2SEC}'); delete from mcp_tokens; commit`);
  await op.destroy();
  await govKit(h, k).resetBaseline();
  await h.close();
});
const get = async (who: string, url: string) => (await k.api(who, 'GET', url)) as { status: number; json: any; text: string };
/** What the database says a viewer may see: the requests, from the ground truth, not from the code under test. */
async function visibleRequests(who: 'all' | string): Promise<string[]> {
  if (who === 'all') return (await h.owner<{ id: string }>('select id from action_requests')).map((r) => r.id);
  return (await h.owner<{ id: string }>(
    `select r.id from action_requests r join agents ag on ag.id = r.agent_id
     where r.requester_account_id = (select id from accounts where username = $1)
        or ag.use_case_id in (select use_case_id from use_case_owners where account_id = (select id from accounts where username = $1))`, [who])).map((r) => r.id);
}
const eventsFor = async (ids: string[], includeNoRequest: boolean) =>
  Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where request_id = any($1::uuid[]) ${includeNoRequest ? 'or request_id is null' : ''}`, [ids]))[0]!.n);
const denialsFor = async (ids: string[]) => Number((await h.owner<{ n: string }>(`select count(*) n from decisions where decision = 'DENY' and request_id = any($1::uuid[])`, [ids]))[0]!.n);
const decisionsFor = async (ids: string[]) => Number((await h.owner<{ n: string }>(`select count(*) n from decisions where request_id = any($1::uuid[])`, [ids]))[0]!.n);
async function pageAll(who: string, base = '/api/v1/audit?limit=7') {
  const seen: string[] = [];
  let before: string | null = null;
  let total = -1;
  // The guard against a page chain that never ends comes from the first answer: as many pages as `total` needs at this page size, plus two. (A fixed 200 pages of 7 stopped at 1400 events,
  // which a full suite exceeds; if paging loses or repeats an event, the length assertions that follow each call still fail.)
  const pageSize = Number(/[?&]limit=(\d+)/.exec(base)?.[1] ?? 20);
  let maxPages = Number.POSITIVE_INFINITY;
  for (let i = 0; i < maxPages; i += 1) {
    const r = await get(who, `${base}${before ? `&before_seq=${before}` : ''}`);
    expect(r.status, r.text).toBe(200);
    total = r.json.total;
    maxPages = Math.ceil(total / pageSize) + 2;
    seen.push(...r.json.events.map((e: any) => e.requestId));
    before = r.json.nextBeforeSeq;
    if (!before) break;
  }
  return { seen, total };
}
describe('Administrator, Reviewer and Auditor see every object; findings only where R11.13 allows', () => {
  it('the dashboard, lists and counts include both use cases, and each one agrees with the database', async () => {
    for (const who of ['demo-admin', 'demo-reviewer', 'demo-auditor']) {
      const d = await get(who, '/api/v1/dashboard');
      expect(d.status, who).toBe(200);
      expect(d.json.scope).toBe('ALL');
      expect(d.json.inventory.agents.items.map((a: any) => a.name).sort()).toEqual(['SecondAgent v1.0', 'SupportRefundAgent v1.0']);
      expect(d.json.inventory.datasets.items.map((x: any) => x.name)).toEqual(expect.arrayContaining(['second_dataset', 'unlinked_dataset']));
      expect(d.json.inventory.datasets.items.find((x: any) => x.name === 'unlinked_dataset').unlinked).toBe(true); // R2.10: marked, not hidden
      expect(d.json.recentDecisions.total).toBe(await decisionsFor(await visibleRequests('all')));
      expect(d.json.recordedDenials.total).toBe(await denialsFor(await visibleRequests('all')));
    }
    const admin = await get('demo-admin', '/api/v1/denials');
    expect(admin.json.items.every((x: any) => Array.isArray(x.findingCodes))).toBe(true);
    const all = await pageAll('demo-auditor');
    expect(all.total).toBe(Number((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n));
    expect(all.seen).toHaveLength(all.total);
  });
});
describe('a use-case owner sees only the use cases they are ASSIGNED to, and what is linked to them', () => {
  it('lists, totals, search results, pagination and single reads all agree: nothing of the other use case, in a list or in a count', async () => {
    const d = await get('demo-business-owner', '/api/v1/dashboard');
    expect(d.json.scope).toBe('OWNER');
    const inv = d.json.inventory;
    expect(inv.agents).toMatchObject({ total: 1 });
    expect(inv.agents.items.map((a: any) => a.name)).toEqual(['SupportRefundAgent v1.0']);
    expect(inv.useCases.items.map((u: any) => u.name)).toEqual(['Customer Support Refund Assistant']);
    expect(inv.datasets.items.map((x: any) => x.name)).not.toContain('second_dataset');
    expect(inv.datasets.items.map((x: any) => x.name)).not.toContain('unlinked_dataset'); // an object linked to no use case is visible to the all-object roles only
    for (const list of Object.values(inv) as any[]) expect(list.total).toBe(list.items.length); // a total never counts what the list does not show
    const mine = await visibleRequests('demo-business-owner');
    expect(mine).toContain(u1req.requestId);
    expect(mine).not.toContain(u2req.requestId);
    expect(d.json.recentDecisions.total).toBe(await decisionsFor(mine));
    expect(d.json.recordedDenials.total).toBe(await denialsFor(mine));
    expect(d.json.recordedDenials.items.map((x: any) => x.requestId)).not.toContain(u2req.requestId);
    expect(JSON.stringify(d.json.recentDecisions.items)).not.toContain(u2req.requestId);
    // The audit search: total, pages and events all from the same filter.
    const { seen, total } = await pageAll('demo-business-owner');
    expect(total).toBe(await eventsFor(mine, false));
    expect(seen).toHaveLength(total);
    expect(seen.every((id) => mine.includes(id))).toBe(true);
    expect(seen).not.toContain(null); // events that belong to no request are for the all-object roles
    // Filters cannot widen it.
    const widened = await get('demo-business-owner', `/api/v1/audit?request_id=${u2req.requestId}`);
    expect(widened.json).toMatchObject({ total: 0, events: [] });
    const byAgent = await get('demo-business-owner', `/api/v1/audit?agent_id=${A2}`);
    expect(byAgent.json).toMatchObject({ total: 0, events: [] });
    // Single object reads: the same 404 as for an object that does not exist.
    const missing = await get('demo-business-owner', `/api/v1/agents/00000000-0000-4000-8000-0000000000ee`);
    for (const url of [`/api/v1/agents/${A2}`, `/api/v1/agents/${A2}/scope`, `/api/v1/assets/usecases/${U2}`, `/api/v1/assets/datasets/${D2}`, `/api/v1/assets/datasets/${D3}`, `/api/v1/requests/${u2req.requestId}/timeline`]) {
      const r = await get('demo-business-owner', url);
      expect(r.status, url).toBe(404);
      expect(r.json, url).toEqual(missing.json);
    }
    expect((await get('demo-business-owner', `/api/v1/agents/${IDS.agent}`)).status).toBe(200);
    expect((await get('demo-business-owner', `/api/v1/requests/${u1req.requestId}/timeline`)).status).toBe(200);
    // Alerts: only the use case's own. The count agrees.
    const alerts = await get('demo-business-owner', '/api/v1/alerts');
    expect(alerts.json.items.map((a: any) => a.id)).toContain(alertU1);
    expect(alerts.json.items.map((a: any) => a.id)).not.toContain(alertU2);
    expect(alerts.json.total).toBe(alerts.json.items.length);
    const mon = await get('demo-business-owner', '/api/v1/monitoring');
    expect(mon.status).toBe(200);
    expect(mon.json.alerts.items.map((a: any) => a.id)).not.toContain(alertU2);
    expect(mon.json.editable).toBeNull(); // visible is not editable
    // Findings are not shown to an owner (R11.13): not in the timeline, the denial list or the audit search.
    expect(d.json.recordedDenials.items.every((x: any) => x.findingCodes === undefined)).toBe(true);
    expect(JSON.stringify((await get('demo-business-owner', `/api/v1/requests/${u1req.requestId}/timeline`)).json.events)).not.toMatch(/"findings"/);
  });
  it('the second owner sees the second use case and nothing of the first; the same definition applies to them', async () => {
    const d = await get('u2-owner', '/api/v1/dashboard');
    expect(d.json.inventory.agents.items.map((a: any) => a.name)).toEqual(['SecondAgent v1.0']);
    expect(d.json.inventory.datasets.items.map((x: any) => x.name)).toEqual(['second_dataset']);
    const mine = await visibleRequests('u2-owner');
    expect(mine).toEqual([u2req.requestId]);
    expect((await pageAll('u2-owner')).total).toBe(await eventsFor(mine, false));
    expect((await get('u2-owner', `/api/v1/agents/${IDS.agent}`)).status).toBe(404);
    expect((await get('u2-owner', `/api/v1/requests/${u1req.requestId}/timeline`)).status).toBe(404);
    expect((await get('u2-owner', '/api/v1/alerts')).json.items.map((a: any) => a.id)).toEqual([alertU2]);
  });
  it('holding an owner ROLE without being assigned to a use case grants nothing: the role name alone is not access', async () => {
    const d = await get('floating-owner', '/api/v1/dashboard');
    expect(d.json.scope).toBe('REQUESTER');
    for (const list of Object.values(d.json.inventory) as any[]) expect(list).toMatchObject({ total: 0, items: [] });
    expect(d.json.alerts).toMatchObject({ total: 0, items: [] });
    expect((await get('floating-owner', '/api/v1/monitoring')).status).toBe(403);
    expect((await get('floating-owner', `/api/v1/agents/${IDS.agent}`)).status).toBe(404);
    expect((await pageAll('floating-owner')).total).toBe(0);
  });
});
describe('a plain Requester sees only their own requests and summaries', () => {
  it('own decisions, denials and audit events only; no inventory object, no alert, no Monitoring; the Limitations view is open to everyone', async () => {
    const d = await get('demo-requester', '/api/v1/dashboard');
    expect(d.json).toMatchObject({ scope: 'REQUESTER', inventoryAvailable: false, alertsAvailable: false });
    for (const list of Object.values(d.json.inventory) as any[]) expect(list).toMatchObject({ total: 0, items: [] });
    const mine = await visibleRequests('demo-requester');
    expect(mine).not.toContain(u2req.requestId);
    expect(d.json.recentDecisions.total).toBe(await decisionsFor(mine));
    expect(d.json.recordedDenials.total).toBe(await denialsFor(mine));
    const { seen, total } = await pageAll('demo-requester');
    expect(total).toBe(await eventsFor(mine, false));
    expect(seen.every((id) => mine.includes(id))).toBe(true);
    expect((await get('demo-requester', '/api/v1/monitoring')).status).toBe(403);
    expect((await get('demo-requester', `/api/v1/agents/${IDS.agent}`)).status).toBe(404);
    expect((await get('demo-requester', '/api/v1/alerts')).json).toMatchObject({ total: 0, items: [] });
    const lim = await get('demo-requester', '/api/v1/limitations');
    expect(lim.status).toBe(200);
    expect(lim.json.items.length).toBeGreaterThanOrEqual(11);
    // The requester's own request timeline is theirs: the existing UI route uses the same definition.
    expect((await get('demo-requester', `/api/v1/requests/${u1req.requestId}/timeline`)).status).toBe(200);
    expect((await get('demo-requester', `/api/v1/requests/${u2req.requestId}/timeline`)).status).toBe(404);
    expect((await get('demo-requester', '/api/v1/requests')).json.requests.map((r: any) => r.id)).not.toContain(u2req.requestId);
  });
});
describe('S5 repair: the existing /requests and /outbox use the one visibility definition, and an assigned Security Owner sees only their use case', () => {
  // Added with the S5 repair. These three tests establish exactly what they assert and nothing wider: the request list, the Demonstration Outbox, and one more owner role.
  const outboxOf = async (who: string) => ((await get(who, '/api/v1/outbox')).json.entries as { requestId: string }[]).map((e) => e.requestId);
  const requestIdsOf = async (who: string) => ((await get(who, '/api/v1/requests')).json.requests as { id: string }[]).map((r) => r.id);
  it('an owner who is not assigned to a use case cannot see its requests in /requests: the unassigned owner sees neither use case, and the second use case\'s owner sees only their own', async () => {
    expect((await get('floating-owner', '/api/v1/requests')).status).toBe(200);
    const floating = await requestIdsOf('floating-owner');
    expect(floating).not.toContain(u1req.requestId);
    expect(floating).not.toContain(u2req.requestId);
    const second = await requestIdsOf('u2-owner');
    expect(second).toContain(u2req.requestId);
    expect(second).not.toContain(u1req.requestId); // another use case's request
    const first = await requestIdsOf('demo-business-owner');
    expect(first).toContain(u1req.requestId);
    expect(first).not.toContain(u2req.requestId);
    // The list agrees with what the database says each person may see.
    expect([...second].sort()).toEqual([...(await visibleRequests('u2-owner'))].sort());
    expect([...floating].sort()).toEqual([...(await visibleRequests('floating-owner'))].sort());
  });
  it('an owner who is not assigned to a use case cannot see its Demonstration Outbox entries in /outbox', async () => {
    await h.owner(`insert into customer_messages_demo (request_id, body) values ($1, 'outbox entry of the first use case (synthetic)'), ($2, 'outbox entry of the second use case (synthetic)')`, [u1req.requestId, u2req.requestId]);
    const floating = await outboxOf('floating-owner');
    expect(floating).not.toContain(u1req.requestId);
    expect(floating).not.toContain(u2req.requestId);
    const second = await outboxOf('u2-owner');
    expect(second).toContain(u2req.requestId);
    expect(second).not.toContain(u1req.requestId);
    const first = await outboxOf('demo-business-owner');
    expect(first).toContain(u1req.requestId);
    expect(first).not.toContain(u2req.requestId);
    // The all-object roles still see both, and the requester of the first request sees only theirs.
    expect(await outboxOf('demo-admin')).toEqual(expect.arrayContaining([u1req.requestId, u2req.requestId]));
    const requester = await outboxOf('demo-requester');
    expect(requester).toContain(u1req.requestId);
    expect(requester).not.toContain(u2req.requestId);
  });
  it('a Security Owner assigned to a use case sees only that use case: the seeded one the first, a second one the second', async () => {
    const first = await get('demo-security-owner', '/api/v1/dashboard');
    expect(first.json.scope).toBe('OWNER');
    expect(first.json.inventory.agents.items.map((a: any) => a.name)).toEqual(['SupportRefundAgent v1.0']);
    expect(first.json.inventory.useCases.items.map((u: any) => u.name)).toEqual(['Customer Support Refund Assistant']);
    expect((await get('demo-security-owner', `/api/v1/agents/${A2}`)).status).toBe(404);
    expect((await get('demo-security-owner', `/api/v1/requests/${u2req.requestId}/timeline`)).status).toBe(404);
    expect((await get('demo-security-owner', '/api/v1/alerts')).json.items.map((a: any) => a.id)).not.toContain(alertU2);
    expect(await requestIdsOf('demo-security-owner')).not.toContain(u2req.requestId);
    const second = await get('u2-security', '/api/v1/dashboard');
    expect(second.json.scope).toBe('OWNER');
    expect(second.json.inventory.agents.items.map((a: any) => a.name)).toEqual(['SecondAgent v1.0']);
    expect(second.json.inventory.datasets.items.map((x: any) => x.name)).toEqual(['second_dataset']);
    expect((await get('u2-security', `/api/v1/agents/${IDS.agent}`)).status).toBe(404);
    expect((await get('u2-security', `/api/v1/requests/${u1req.requestId}/timeline`)).status).toBe(404);
    expect((await get('u2-security', '/api/v1/alerts')).json.items.map((a: any) => a.id)).toEqual([alertU2]);
    const mine = await visibleRequests('u2-security');
    expect(mine).toContain(u2req.requestId);
    expect(mine).not.toContain(u1req.requestId);
    expect((await pageAll('u2-security')).total).toBe(await eventsFor(mine, false));
    expect(await requestIdsOf('u2-security')).toEqual([u2req.requestId]);
  });
});
describe('the MCP read API: the intersection of token scopes, current authorization and object-level visibility', () => {
  it('a use-case owner token returns only their use case through every tool; the other use case is the same 404', async () => {
    const t = await issueMcpToken(op, { accountId: GOV.acct.business, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    const call = async (url: string) => {
      const r = await h.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${t.token}` } });
      return { status: r.statusCode, json: (() => { try { return JSON.parse(r.body); } catch { return null; } })(), text: r.body };
    };
    const agents = await call('/api/v1/read/agents');
    expect(agents.json.agents.map((a: any) => a.name)).toEqual(['SupportRefundAgent v1.0']);
    expect(agents.json.total).toBe(1);
    expect((await call(`/api/v1/read/agents/${A2}/scope`)).status).toBe(404);
    expect((await call(`/api/v1/read/agents/${IDS.agent}/scope`)).status).toBe(200);
    expect((await call(`/api/v1/read/requests/${u2req.requestId}/audit`)).status).toBe(404);
    expect((await call(`/api/v1/read/requests/${u1req.requestId}/audit`)).status).toBe(200);
    expect((await call(`/api/v1/read/decisions/${u2req.decisionId}/explanation`)).status).toBe(404);
    const ex = await call(`/api/v1/read/decisions/${u1req.decisionId}/explanation`);
    expect(ex.status).toBe(200);
    expect(ex.json).toMatchObject({ aiGenerated: false, reasonCode: 'DATASET_ACCESS_NOT_APPROVED' });
    expect(ex.json.explanation).toBeTruthy();
    expect(ex.json.findingCodes).toBeUndefined(); // not for an owner
    const both = await call('/api/v1/read/alerts');
    expect(both.json.alerts.items.map((a: any) => a.id)).toContain(alertU1);
    expect(both.json.alerts.items.map((a: any) => a.id)).not.toContain(alertU2);
    expect(both.json.recordedPolicyDenials.items.map((x: any) => x.requestId)).not.toContain(u2req.requestId);
    expect(both.json.recordedPolicyDenials.title).toBe('Recorded policy denials');
    expect(both.json.recordedPolicyDenials.note).toMatch(/not a determination that anything legal or regulatory was violated/);
    // An Administrator token sees both, and the findings.
    const adm = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    const r = await h.app.inject({ method: 'GET', url: `/api/v1/read/decisions/${u2req.decisionId}/explanation`, headers: { authorization: `Bearer ${adm.token}` } });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).findingCodes).toEqual(expect.arrayContaining(['DATASET_ACCESS_NOT_APPROVED']));
  });
});
