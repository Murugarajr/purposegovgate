import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DISPATCH_GRACE_MS, sweepDispatchOnce } from '../../src/execute/dispatch-sweeper';
import { createFaultDb, type FaultPlan } from './faults';
import { govKit } from './gov-kit';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit } from './hosted-kit';
import { gate, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// H-15 (reservation races) and H-17 (uncertain reservation COMMIT), approved at the S4 preflight. Only the handler that saw its reservation COMMIT
// acknowledged may make the one provider call. After an uncertain COMMIT, even when reconciliation finds the reservation, nothing dispatches (D4).
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
const closers: Harness[] = [];
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  g = govKit(h, k);
  hk = hostedKit(h, k);
}, 120_000);
afterAll(async () => { for (const x of closers) await x.close(); await g.resetBaseline(); await h.close(); });
const needApproval = (rule: string) => g.apply((d) => d.policy_rules.push(g.newRule(rule, { resource: IDS.draftTool }, { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' })), { bumpPolicy: true });

describe('H-15: reservation races', () => {
  it('20 parallel intakes with the same key and parameters make ONE request, ONE reservation and ONE provider call; the others resolve to it or are told it is in progress', async () => {
    const hold = gate();
    model.script.push({ holdUntil: hold.promise });
    const n = model.calls;
    const body = hk.draftBody({ idempotency_key: k.newKey() });
    const ref = await h.ref();
    const all = Array.from({ length: 20 }, () => h.post(body, { ref }));
    await model.reached(n + 1);
    hold.open();
    const results = await Promise.all(all);
    const created = results.filter((r) => r.json?.replay === false);
    expect(created).toHaveLength(1); // exactly one original
    for (const r of results.filter((x) => x.json?.replay !== false)) {
      expect(r.status === 409 ? r.json.error : r.json.status, JSON.stringify(r.json)).toMatch(/ACTION_IN_PROGRESS|DISPATCHED|EXECUTED|RESULT_RECORDED/);
      expect(r.json.output).toBeUndefined(); // only the original call carries the output
    }
    expect(model.calls - n).toBe(1);
    const id = created[0]!.json.request_id as string;
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key as string])).toBe(1);
    expect((await hk.attempts(id)).filter((a) => a.outcome === 'DISPATCHED')).toHaveLength(1);
    expect(await k.count('select count(*) n from dispatch_leases where request_id = $1', [id])).toBe(1);
  });
  it('20 parallel /execute calls on one AUTHORIZED hosted request: ONE reservation, ONE consumed approval and ONE provider call', async () => {
    expect((await needApproval('RULE-H15-DRAFT')).status).toBe(200);
    try {
      const a = await hk.approvedDraft();
      const hold = gate();
      model.script.push({ holdUntil: hold.promise });
      const n = model.calls;
      const all = Array.from({ length: 20 }, async () => k.execute(a.requestId, await h.ref()));
      await model.reached(n + 1);
      hold.open();
      const results = await Promise.all(all);
      const originals = results.filter((r) => r.json?.release === 'RELEASED');
      expect(originals).toHaveLength(1);
      for (const r of results.filter((x) => x.json?.release !== 'RELEASED')) {
        expect(r.status === 409 ? r.json.error : r.json.status, JSON.stringify(r.json)).toMatch(/ACTION_IN_PROGRESS|DISPATCHED|EXECUTED|RESULT_RECORDED/);
        expect(r.text).not.toContain(originals[0]!.json.output.text);
      }
      expect(model.calls - n).toBe(1);
      expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
      expect((await hk.attempts(a.requestId)).filter((x) => x.outcome === 'DISPATCHED')).toHaveLength(1);
    } finally {
      await g.resetBaseline();
    }
  });
});

describe('H-17: an uncertain reservation COMMIT never leads to a dispatch', () => {
  async function withFault(plan: FaultPlan, fn: (x: { h2: Harness; m2: ScriptedProvider; hk2: ReturnType<typeof hostedKit>; k2: ReturnType<typeof refundKit>; g2: ReturnType<typeof govKit> }) => Promise<void>) {
    const m2 = scriptedProvider();
    const h2 = await startHarness({ model: m2, recheckMs: 50 }, {}, { makeDb: (url) => createFaultDb(url, plan, { max: 10 }) });
    closers.push(h2);
    const k2 = refundKit(h2);
    await fn({ h2, m2, hk2: hostedKit(h2, k2), k2, g2: govKit(h2, k2) });
  }
  const sweptUnknown = async (hh: Harness, hkk: ReturnType<typeof hostedKit>, id: string) => {
    const at = new Date((await hkk.request(id)).dispatched_at!).getTime();
    await sweepDispatchOnce({ db: hh.db, modelTimeoutMs: hh.config.modelTimeoutMs, clock: () => new Date(at + hh.config.modelTimeoutMs + DISPATCH_GRACE_MS + 1) });
    expect((await hkk.request(id)).status).toBe('OUTCOME_UNKNOWN');
  };
  it('intake, committed but the acknowledgement was lost: reconciliation finds the reservation, returns status only, and NO provider call is ever made; the sweeper resolves it', async () => {
    await withFault({ kind: 'dropResponseAfterCommit', when: /insert into "dispatch_leases"/ }, async ({ h2, m2, hk2 }) => {
      const d = await hk2.draft();
      expect(d.res.status).toBe(200);
      expect(d.res.json).toMatchObject({ status: 'DISPATCHED', hosted_state: 'in_flight' });
      expect(d.res.json.output).toBeUndefined();
      const id = d.res.json.request_id as string;
      expect(await hk2.request(id)).toMatchObject({ status: 'DISPATCHED' });
      expect(m2.calls).toBe(0);
      // A retry with the same key resolves to the original and still sends nothing.
      expect((await h2.post(d.body, { ref: await h2.ref() })).json).toMatchObject({ request_id: id, status: 'DISPATCHED', replay: true });
      expect(m2.calls).toBe(0);
      await sweptUnknown(h2, hk2, id);
      expect(m2.calls).toBe(0);
    });
  });
  it('intake, the COMMIT is still unresolved: the answer is outcome_unconfirmed, and when it lands later nothing dispatches either', async () => {
    const hold = gate();
    await withFault({ kind: 'delayCommit', when: /insert into "dispatch_leases"/, ms: 0, holdUntil: hold.promise }, async ({ h2, m2, hk2 }) => {
      const body = hk2.draftBody({ idempotency_key: h2.body().idempotency_key as string });
      const r = await h2.post(body, { ref: await h2.ref() });
      expect(r.status).toBe(504);
      expect(r.json.error).toBe('outcome_unconfirmed');
      expect(await hk2.unresolvedTxns()).toHaveLength(1); // proof from the database: the reservation is neither committed nor rolled back yet
      expect(m2.calls).toBe(0);
      hold.open();
      const row = await new Promise<{ id: string }>((resolve, reject) => {
        const end = Date.now() + 10_000;
        const poll = async () => { const x = await h2.owner<{ id: string }>('select id from action_requests where idempotency_key = $1', [body.idempotency_key as string]); if (x[0]) resolve(x[0]); else if (Date.now() > end) reject(new Error('the reservation never landed')); else setTimeout(poll, 40); };
        void poll();
      });
      expect(await hk2.request(row.id)).toMatchObject({ status: 'DISPATCHED' });
      expect(m2.calls).toBe(0); // the handler never had an acknowledged COMMIT, so no one calls the provider
      await sweptUnknown(h2, hk2, row.id);
      expect(m2.calls).toBe(0);
    });
  });
  it('/execute, committed but the acknowledgement was lost: the committed status is returned, the approval is CONSUMED once, and NO provider call is made', async () => {
    await withFault({ kind: 'dropResponseAfterCommit', when: /insert into "dispatch_leases"/ }, async ({ h2, m2, hk2, k2, g2 }) => {
      expect((await g2.apply((d) => d.policy_rules.push(g2.newRule('RULE-H17-DRAFT', { resource: IDS.draftTool }, { effect: 'REQUIRE_APPROVAL', approver_role: 'BUSINESS_OWNER' })), { bumpPolicy: true })).status).toBe(200);
      try {
        const a = await hk2.approvedDraft();
        const r = await k2.execute(a.requestId, a.ref);
        expect(r.status).toBe(200);
        expect(r.json).toMatchObject({ status: 'DISPATCHED' });
        expect(r.json.output).toBeUndefined();
        expect(m2.calls).toBe(0);
        expect((await k2.approvalOf(a.requestId))!.status).toBe('CONSUMED');
        expect((await hk2.attempts(a.requestId)).filter((x) => x.outcome === 'DISPATCHED')).toHaveLength(1);
        const again = await k2.execute(a.requestId, await h2.ref());
        expect(again.json.output).toBeUndefined();
        expect(m2.calls).toBe(0);
        await sweptUnknown(h2, hk2, a.requestId);
        expect(m2.calls).toBe(0);
      } finally {
        await g2.resetBaseline();
      }
    });
  });
});
