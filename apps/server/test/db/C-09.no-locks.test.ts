import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withExecutionTx, withGovernanceTx } from '../../src/db/tx';
import { createHttpAdapter } from '../../src/model/adapter';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// C-09 (R32.3, design 6.1): during a provider call the server holds no database lock and no open transaction. Both reservation paths are checked:
// the same-call ALLOW intake (T_intake) and the explicit /execute on an AUTHORIZED request (T_reserve).
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  g = govKit(h, k);
  hk = hostedKit(h, k);
}, 120_000);
afterAll(async () => { await g.resetBaseline(); await h.close(); });
describe('C-09: no locks across the model call', () => {
  it('T_intake: while the provider call is in flight there are no advisory, row or transaction-id locks and no open transaction on any application connection; the reservation IS already committed', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const call = hk.draft();
    await model.reached(n + 1);
    expect(await hk.serverLocks()).toEqual([]);
    expect(await hk.serverIdleInTx()).toEqual([]);
    const row = (await h.owner<{ id: string; status: string }>(`select id, status from action_requests where status = 'DISPATCHED' order by created_at desc limit 1`))[0]!;
    expect(row.status).toBe('DISPATCHED'); // durable and visible to everyone before anything was sent
    // A governance mutation is not blocked by the in-flight call: it takes exclusive L1 immediately.
    const susp = await k.gov('demo-admin', 'config/diff', { document: (await g.config()).document });
    expect(susp.status).toBe(200);
    hold.open();
    expect((await call).res.json.status).toBe('EXECUTED');
    expect(await hk.serverLocks()).toEqual([]);
  });
  it('T_reserve: the same for an approved request executed through /execute', async () => {
    expect((await g.apply((d) => d.policy_rules.push(g.newRule('RULE-C09-DRAFT', { resource: IDS.draftTool }, { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' })), { bumpPolicy: true })).status).toBe(200);
    try {
      const a = await hk.approvedDraft();
      const hold = gate();
      model.script.push({ holdUntil: hold.promise });
      const n = model.calls;
      const exec = k.execute(a.requestId, a.ref);
      await model.reached(n + 1);
      expect(await hk.serverLocks()).toEqual([]);
      expect(await hk.serverIdleInTx()).toEqual([]);
      expect((await hk.request(a.requestId)).status).toBe('DISPATCHED');
      expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED'); // consumed in the reservation transaction, before any call
      hold.open();
      const r = await exec;
      expect(r.json).toMatchObject({ status: 'EXECUTED', release: 'RELEASED' });
      expect(r.json.output.text).toBeTruthy();
    } finally {
      await g.resetBaseline();
    }
  });
  it('a provider call attempted inside a governed transaction is refused by the adapter itself, shared or exclusive', async () => {
    const adapter = createHttpAdapter({ baseUrl: 'http://127.0.0.1:1/v1', model: 'm', apiKey: 'k', timeoutMs: 1000, fetchImpl: (async () => { throw new Error('must not be reached'); }) as unknown as typeof fetch });
    await expect(withExecutionTx(h.db, 'intake', () => adapter.complete([{ role: 'user', content: 'x' }]))).rejects.toThrow(/network call attempted inside a governed transaction/);
    await expect(withGovernanceTx(h.db, () => adapter.complete([{ role: 'user', content: 'x' }]))).rejects.toThrow(/network call attempted inside a governed transaction/);
  });
});
