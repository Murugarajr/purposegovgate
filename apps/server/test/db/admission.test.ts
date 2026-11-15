import { DEFAULT_MONITORING_CONFIG, READ_SCOPES } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { DISPATCH_GRACE_MS, sweepDispatchOnce } from '../../src/execute/dispatch-sweeper';
import { sweepOnce } from '../../src/governance/sweeper';
import { issueIntegrationCredential } from '../../src/integration-credentials';
import { issueMcpToken, listMcpTokens, revokeMcpToken } from '../../src/mcp-tokens';
import { scanOnce } from '../../src/monitor/worker';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { monitorKit } from './monitor-kit';
import { TEST_DB_NAME } from './test-target';
// admission (task 27.1, R29.10, R29.22, S6 amendments 5 and 6): what Reset Maintenance Mode refuses and what it still allows. MAINTENANCE is set here with a library-level transition (the
// reset CLI arrives in 27.2): one governance-locked update of `system_state.mode`, exactly what `reset start` will do. Nothing here uses a route that sets the mode.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let mk: ReturnType<typeof monitorKit>;
let g: ReturnType<typeof govKit>;
let model: ScriptedProvider;
let op: Db;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
  mk = monitorKit(h, k);
  g = govKit(h, k);
  op = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
  await mk.resetMonitor();
});
afterEach(async () => {
  await setMode('NORMAL');
});
afterAll(async () => {
  await setMode('NORMAL');
  await mk.resetMonitor();
  await h.owner(`delete from mcp_tokens`).catch(() => undefined);
  await g.resetBaseline();
  await op.destroy();
  await h.close();
});
const setMode = (mode: 'NORMAL' | 'MAINTENANCE') => k.govern(`update system_state set mode = '${mode}'`);
const REFUSED = 'ENVIRONMENT_RESET_IN_PROGRESS';
const count = (sqlText: string, params: unknown[] = []) => k.count(sqlText, params);

describe('MAINTENANCE refuses everything that begins work, decides, changes governance, executes, releases or exports', () => {
  it('intake: a new Action Request is refused, creates nothing, and evaluates nothing', async () => {
    const ref = await h.ref();
    const before = await count('select count(*) n from action_requests');
    await setMode('MAINTENANCE');
    const r = await h.post(h.body(), { ref });
    expect(r.status).toBe(503);
    expect(r.json.error ?? r.json.primary_reason_code).toBe(REFUSED);
    expect(await count('select count(*) n from action_requests')).toBe(before);
  });
  it('the demo console (Requester Session Reference issuance) is refused', async () => {
    await setMode('MAINTENANCE');
    const r = await k.api('demo-requester', 'POST', '/api/v1/demo/chat', { message: 'Look up the HR record for EMP-001' });
    expect(r.status).toBe(503);
    expect(r.json.error).toBe(REFUSED);
  });
  it('an approval decision is refused and the task stays PENDING', async () => {
    const s = await k.submit();
    await setMode('MAINTENANCE');
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    expect(d.status).toBe(503);
    expect(JSON.stringify(d.json)).toContain(REFUSED);
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
  });
  it('an execution attempt is refused: no effect, no attempt row, no invocation start, and the request stays AUTHORIZED', async () => {
    const a = await k.authorized();
    await setMode('MAINTENANCE');
    const e = await k.execute(a.requestId, a.ref);
    expect(e.status).toBe(503);
    expect(e.json.error ?? e.json.primary_reason_code).toBe(REFUSED);
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect(await count('select count(*) n from execution_attempts where request_id = $1', [a.requestId])).toBe(0);
    expect(await count('select count(*) n from usage_starts where request_id = $1', [a.requestId])).toBe(0);
    await setMode('NORMAL');
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED'); // nothing was consumed or lost by the refusal
  });
  it('a governance mutation (suspension) and a monitoring configuration edit are refused and change nothing', async () => {
    await setMode('MAINTENANCE');
    const s = await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'maintenance test' });
    expect(s.status).toBe(503);
    expect(s.json.error).toBe(REFUSED);
    expect((await h.owner<{ status: string }>(`select status from agents where id = '${IDS.agent}'`))[0]!.status).toBe('ACTIVE');
    const c = await k.api('demo-admin', 'POST', '/api/v1/monitoring/config', { reason: 'maintenance test', config: { base_version: 1, value: { ...DEFAULT_MONITORING_CONFIG, costs: { model_invocation: 2, tool_invocation: 1 } } } });
    expect(c.status).toBe(503);
    expect(c.json.error).toBe(REFUSED);
    expect(await count('select count(*) n from monitoring_config_versions')).toBe(1);
  });
  it('an alert status change is a governance-style write and is refused; the alert stays as it was', async () => {
    await mk.resetMonitor();
    await mk.denied('HR');
    await scanOnce({ db: h.db });
    const [alert] = await mk.alerts();
    expect(alert).toBeDefined();
    await setMode('MAINTENANCE');
    const r = await k.api('demo-reviewer', 'POST', `/api/v1/alerts/${alert.id}/status`, { status: 'ACKNOWLEDGED' });
    expect(r.status).toBe(503);
    expect(r.json.error).toBe(REFUSED);
    expect((await mk.alerts(`id = '${alert.id}'`))[0].status).toBe('OPEN');
    await mk.resetMonitor();
  });
  it('an evidence export is refused because it writes an audit event, and writes none; it works again after maintenance', async () => {
    const a = await k.authorized();
    await k.execute(a.requestId, a.ref);
    const before = await count(`select count(*) n from audit_events where action = 'EVIDENCE_EXPORTED'`);
    await setMode('MAINTENANCE');
    const r = await k.api('demo-auditor', 'POST', `/api/v1/requests/${a.requestId}/export`, {});
    expect(r.status).toBe(503);
    expect(r.json.error).toBe(REFUSED);
    expect(await count(`select count(*) n from audit_events where action = 'EVIDENCE_EXPORTED'`)).toBe(before);
    await setMode('NORMAL');
    expect((await k.api('demo-auditor', 'POST', `/api/v1/requests/${a.requestId}/export`, {})).status).toBe(200);
  });
  it('output release is refused and returns no output', async () => {
    const d = await hk.draft();
    expect(d.res.json.status).toBe('EXECUTED');
    await setMode('MAINTENANCE');
    const rel = await hk.gwRelease(d.requestId, await h.ref());
    expect(rel.status).toBe(503);
    expect(rel.text).not.toContain(DRAFT_TEXT);
    expect(JSON.stringify(rel.json)).toContain(REFUSED);
  });
  it('the monitor scan and the expiry sweeper do nothing', async () => {
    await setMode('MAINTENANCE');
    expect((await scanOnce({ db: h.db })).skipped).toBe('MAINTENANCE');
    expect(await sweepOnce({ db: h.db })).toMatchObject({ expired: 0, claimed: 0 });
  });
});

describe('MAINTENANCE still allows the narrowly defined operational operations (R29.22, S6 amendments 5 and 7)', () => {
  it('read-only governance views and status queries work; so does login and logout', async () => {
    await setMode('MAINTENANCE');
    const login = await k.login('demo-admin'); // session creation
    expect(login.cookie).toBeTruthy();
    const dash = await k.api('demo-admin', 'GET', '/api/v1/dashboard');
    expect(dash.status).toBe(200);
    expect((await k.api('demo-admin', 'GET', '/api/v1/monitoring')).status).toBe(200);
    expect((await k.api('demo-auditor', 'GET', '/api/v1/audit')).status).toBe(200);
    const session = await k.api('demo-requester', 'GET', '/api/v1/session');
    expect(session.status).toBe(200);
    expect(session.json.maintenance).toBe(true); // the shell shows its banner from this flag (a field of an existing body, not a route: O-03)
    await setMode('NORMAL');
    expect((await k.api('demo-requester', 'GET', '/api/v1/session')).json.maintenance).toBe(false);
  });
  it('the read API still enforces token, scope and object authorization and may record last_used_at', async () => {
    const t = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: ['read:agents'], operatorId: 'operator-test' });
    await setMode('MAINTENANCE');
    const used = await h.app.inject({ method: 'GET', url: '/api/v1/read/agents', headers: { authorization: `Bearer ${t.token}` } });
    expect(used.statusCode).toBe(200);
    expect((await h.owner<{ last_used_at: Date | null }>('select last_used_at from mcp_tokens where id = $1', [t.id]))[0]!.last_used_at).not.toBeNull();
    const noScope = await h.app.inject({ method: 'GET', url: `/api/v1/read/alerts`, headers: { authorization: `Bearer ${t.token}` } });
    expect(noScope.statusCode).toBe(403);
    await h.owner('begin; set local session_replication_role = replica; delete from mcp_tokens; commit');
  });
  it('a hosted result that arrives during MAINTENANCE is recorded, but nothing is released; the dispatch sweeper still resolves an overdue call', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const pending = hk.draft();
    await model.reached(model.calls + 1);
    await setMode('MAINTENANCE');
    hold.open();
    const d = await pending;
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED'); // recorded (R29.22), not released
    expect(d.res.text).not.toContain(DRAFT_TEXT);
    expect(await hk.output(d.requestId)).toBeDefined(); // stored, never released during maintenance
    // An overdue call: the sweeper marks it unknown even in maintenance (R29.22, until Quiescence). The call is made in NORMAL mode, then maintenance begins while it is in flight.
    await setMode('NORMAL');
    const hold2 = gate();
    model.script.push({ holdUntil: hold2.promise });
    const pending2 = hk.draft();
    await model.reached(model.calls + 1);
    await setMode('MAINTENANCE');
    const id2 = (await h.owner<{ id: string }>(`select id from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!.id;
    const due = new Date(new Date((await hk.request(id2)).dispatched_at!).getTime() + h.config.modelTimeoutMs + DISPATCH_GRACE_MS + 1);
    expect((await sweepDispatchOnce({ db: h.db, modelTimeoutMs: h.config.modelTimeoutMs, clock: () => due })).marked).toBeGreaterThanOrEqual(1);
    expect((await hk.request(id2)).status).toBe('OUTCOME_UNKNOWN');
    hold2.open();
    await pending2;
  });
});

describe('the Operator CLI credential commands are refused in MAINTENANCE (S6 amendment 6); the read-only listing and the protective revocation of an integration key are not', () => {
  it('issue-integration-key, mcp-token issue and mcp-token revoke are refused; mcp-token list works', async () => {
    const t = await issueMcpToken(op, { accountId: GOV.acct.admin, scopes: [...READ_SCOPES], operatorId: 'operator-test' });
    await setMode('MAINTENANCE');
    await expect(issueMcpToken(op, { accountId: GOV.acct.admin, scopes: ['read:agents'], operatorId: 'operator-test' })).rejects.toMatchObject({ code: REFUSED });
    await expect(revokeMcpToken(op, { tokenId: t.id, operatorId: 'operator-test', reason: 'maintenance test' })).rejects.toMatchObject({ code: REFUSED });
    await expect(issueIntegrationCredential(op, { integrationId: IDS.integration, operatorId: 'operator-test' })).rejects.toMatchObject({ code: REFUSED });
    expect((await listMcpTokens(op)).length).toBeGreaterThan(0);
    expect((await h.owner<{ revoked_at: Date | null }>('select revoked_at from mcp_tokens where id = $1', [t.id]))[0]!.revoked_at).toBeNull();
    await setMode('NORMAL');
    await revokeMcpToken(op, { tokenId: t.id, operatorId: 'operator-test', reason: 'cleanup' });
    await h.owner('begin; set local session_replication_role = replica; delete from mcp_tokens; commit');
  });
});
