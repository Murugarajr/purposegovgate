import { evaluate as realEvaluate } from '@pgg/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { issueIntegrationCredential, revokeIntegrationCredential } from '../../src/integration-credentials';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { DRAFT_TEXT, gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { GOV, refundKit } from './refund-kit';
import { TEST_DB_NAME } from './test-target';
// S4 amendment D3 (amending R33.4): the originating Integration being RETIRED is a confirmed release denial (INTEGRATION_RETIRED), on the agent path
// (which still fails with the generic 401) and on the Requester's own UI path. Credential revocation alone is not retirement. Pre-dispatch hosted
// requests are closed by retirement; DISPATCHED, RESULT_RECORDED and completed requests are untouched. Every integration here is a NEW one: the
// seeded integration is never retired.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
let operator: Db;
let vendorId: string;
const created: string[] = [];
const failEval = { count: 0 };
const evaluateSeam: typeof realEvaluate = (...a) => {
  if (failEval.count > 0) {
    failEval.count -= 1;
    throw new Error('policy engine exploded (test injection)');
  }
  return realEvaluate(...a);
};
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model, evaluate: evaluateSeam });
  k = refundKit(h);
  g = govKit(h, k);
  hk = hostedKit(h, k);
  operator = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
  vendorId = (await h.owner<{ id: string }>('select id from vendors order by id limit 1'))[0]!.id;
}, 120_000);
afterAll(async () => {
  if (created.length) await k.govern(`update integrations set status = 'RETIRED' where id in (${created.map((id) => `'${id}'`).join(',')})`);
  await g.resetBaseline();
  await operator.destroy();
  await h.close();
});
afterEach(async () => { failEval.count = 0; await g.resetBaseline(); });
async function newIntegration(name: string) {
  const r = await k.gov('demo-admin', 'integrations', { name, vendor_id: vendorId, version: '1.0.0', owner_account_id: GOV.acct.business, description: 'D3 test integration', agent_id: IDS.agent, status: 'ACTIVE' });
  const id = r.json.integration.id as string;
  created.push(id);
  const { key } = await issueIntegrationCredential(operator, { integrationId: id, operatorId: 'operator-test' });
  return { id, key };
}
const retire = (id: string) => k.gov('demo-admin', `integrations/${id}/retire`, { reason: 'D3 test' });
/** A hosted draft through the given integration whose own first release did not complete: RESULT_RECORDED, pending its first release. */
async function pending(integ: { id: string; key: string }) {
  const hold = gate();
  model.script.push({ holdUntil: hold.promise });
  const n = model.calls;
  const call = hk.draft({ apiKey: integ.key, integrationId: integ.id });
  await model.reached(n + 1);
  failEval.count = 1;
  hold.open();
  const d = await call;
  failEval.count = 0;
  expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
  return d;
}

describe('D3: integration retirement is a confirmed release denial', () => {
  it('FIRST release: the agent path fails with the generic 401 and discloses nothing; the Requester\'s own UI path is OUTPUT_WITHHELD with INTEGRATION_RETIRED, permanently, though the Agent itself is ACTIVE', async () => {
    const integ = await newIntegration('D3 first release');
    const d = await pending(integ);
    expect((await retire(integ.id)).status).toBe(200);
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED'); // retirement leaves a stored result alone: its output is controlled at release
    const agent = await hk.gwRelease(d.requestId, await h.ref('demo-requester', { integrationId: integ.id }), integ.key);
    expect(agent.status).toBe(401);
    expect(agent.json).toEqual({ error: 'unauthorized' }); // generic: no code, no mention of retirement, no identity
    expect(agent.text).not.toMatch(/retired|INTEGRATION/i);
    expect((await hk.request(d.requestId)).status).toBe('RESULT_RECORDED');
    const ui = await hk.uiRelease('demo-requester', d.requestId);
    expect(ui.status).toBe(200);
    expect(ui.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'WITHHELD', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect(ui.json.output).toBeUndefined();
    expect(ui.text).not.toContain(DRAFT_TEXT);
    expect(await hk.request(d.requestId)).toMatchObject({ status: 'OUTPUT_WITHHELD', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect((await hk.reevals(d.requestId)).at(-1)).toMatchObject({ decision: 'DENY', primary_code: 'INTEGRATION_RETIRED' });
    const again = await hk.uiRelease('demo-requester', d.requestId);
    expect(again.json).toMatchObject({ status: 'OUTPUT_WITHHELD', release: 'NOT_AVAILABLE' });
    expect(again.text).not.toContain(DRAFT_TEXT);
  });
  it('LATER release: after a successful release, retirement withholds that attempt only; status stays EXECUTED', async () => {
    const integ = await newIntegration('D3 later release');
    const d = await hk.draft({ apiKey: integ.key, integrationId: integ.id });
    expect(d.res.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect((await hk.uiRelease('demo-requester', d.requestId)).json.output.text).toBe(DRAFT_TEXT);
    expect((await retire(integ.id)).status).toBe(200);
    const ui = await hk.uiRelease('demo-requester', d.requestId);
    expect(ui.json).toMatchObject({ status: 'EXECUTED', release: 'WITHHELD', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect(ui.json.output).toBeUndefined();
    expect((await hk.request(d.requestId)).status).toBe('EXECUTED');
  });
  it('credential REVOCATION alone is not retirement: the agent path is 401, the Requester\'s separately authorized UI path still releases, and nothing is closed or coded INTEGRATION_RETIRED', async () => {
    const integ = await newIntegration('D3 revocation');
    const d = await pending(integ);
    await revokeIntegrationCredential(operator, { integrationId: integ.id, operatorId: 'operator-test', reason: 'D3 revocation' });
    const agent = await hk.gwRelease(d.requestId, await h.ref('demo-requester', { integrationId: integ.id }), integ.key);
    expect(agent.status).toBe(401);
    expect(agent.json).toEqual({ error: 'unauthorized' });
    const ui = await hk.uiRelease('demo-requester', d.requestId);
    expect(ui.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
    expect(ui.json.output.text).toBe(DRAFT_TEXT);
    expect((await hk.reevals(d.requestId)).at(-1)).toMatchObject({ decision: 'ALLOW', primary_code: null });
    expect(await k.count(`select count(*) n from action_requests where integration_id = $1 and primary_reason_code = 'INTEGRATION_RETIRED'`, [integ.id])).toBe(0);
  });
  it('retirement closes PRE-dispatch hosted requests (AWAITING_APPROVAL and AUTHORIZED) with INTEGRATION_RETIRED, and leaves DISPATCHED, RESULT_RECORDED and completed requests untouched', async () => {
    const integ = await newIntegration('D3 closure');
    expect((await g.apply((d) => d.policy_rules.push(g.newRule('RULE-D3-DRAFT', { resource: IDS.draftTool }, { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' })), { bumpPolicy: true })).status).toBe(200);
    const awaiting = await hk.draft({ apiKey: integ.key, integrationId: integ.id });
    expect(awaiting.res.json.status).toBe('AWAITING_APPROVAL');
    const auth2 = await hk.draft({ apiKey: integ.key, integrationId: integ.id });
    const task = (await k.taskOf(auth2.requestId))!;
    expect((await k.decide(task.id, 'demo-business-owner', { decision: 'APPROVE', request_digest: Buffer.from(task.request_digest).toString('hex') })).status).toBe(200);
    expect((await hk.request(auth2.requestId)).status).toBe('AUTHORIZED');
    // Now remove the approval rule's effect on NEW requests by resetting, then create a held DISPATCHED, a RESULT_RECORDED and a completed request.
    await g.resetBaseline();
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const inflight = hk.draft({ apiKey: integ.key, integrationId: integ.id });
    await model.reached(n + 1);
    const dispatchedId = (await h.owner<{ id: string }>(`select id from action_requests where integration_id = $1 and status = 'DISPATCHED' order by created_at desc limit 1`, [integ.id]))[0]!.id;
    const done = await hk.draft({ apiKey: integ.key, integrationId: integ.id });
    expect(done.res.json.status).toBe('EXECUTED');
    const pend = await pending(integ);
    // Retire while one call is still in flight.
    const r = await retire(integ.id);
    expect(r.status).toBe(200);
    expect(r.json.denied_requests).toBe(2);
    for (const id of [awaiting.requestId, auth2.requestId]) expect(await hk.request(id)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect(await k.approvalOf(auth2.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'LIFECYCLE' });
    expect((await k.taskOf(awaiting.requestId))!.status).toBe('INVALIDATED');
    expect((await hk.request(dispatchedId)).status).toBe('DISPATCHED'); // the dispatch is not recalled
    expect((await hk.request(done.requestId)).status).toBe('EXECUTED');
    expect((await hk.request(pend.requestId)).status).toBe('RESULT_RECORDED');
    hold.open();
    const finished = await inflight;
    // The in-flight call completes and records its result; its own release is then refused (the credential is retired): generic 401, result stays pending.
    expect(finished.res.status).toBe(401);
    expect(finished.res.json).toEqual({ error: 'unauthorized' });
    expect((await hk.request(dispatchedId)).status).toBe('RESULT_RECORDED');
    expect(await hk.output(dispatchedId)).toBeDefined();
    // ...and its output is controlled at release: the Requester's UI path is a confirmed denial.
    expect((await hk.uiRelease('demo-requester', dispatchedId)).json).toMatchObject({ status: 'OUTPUT_WITHHELD', primary_reason_code: 'INTEGRATION_RETIRED' });
  });
});
