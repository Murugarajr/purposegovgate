import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// I-01, USE-CASE leg (task 14.3). With the agent and category legs in I-01.suspension.test.ts this completes the single test
// obligation I-01. The lifecycle change is made through `config/apply`, the real endpoint, never a helper.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
  g = govKit(h, k);
});
afterAll(async () => {
  await g.resetBaseline();
  await h.close();
});
afterEach(async () => g.resetBaseline());

describe('I-01 use-case leg: a use case leaving ACTIVE (R27.19, R5.5)', () => {
  it('closes every open request of the use case USE_CASE_NOT_ACTIVE, leaves an executed request untouched, denies new requests, and resume restores nothing', async () => {
    const awaiting = await k.submit();
    const authorized = await k.authorized();
    const blocked = await k.submit();
    await k.govern(`update action_requests set status = 'BLOCKED_PENDING_REVIEW', previous_status = 'AWAITING_APPROVAL' where id = '${blocked.requestId}'`); // setup only
    const executed = await k.authorized();
    expect((await k.execute(executed.requestId, executed.ref)).json.status).toBe('EXECUTED');
    const rows = await k.refundRows();
    const v0 = (await h.owner<{ version: number }>('select version from use_cases where id = $1', [GOV.useCase]))[0]!.version;

    const r = await g.apply((d) => { d.use_cases[0].status = 'SUSPENDED'; }, { reason: 'Pause the whole use case' });
    expect(r.status).toBe(200);
    expect(r.json.denied_requests).toBeGreaterThanOrEqual(3);
    for (const x of [awaiting, authorized, blocked]) {
      expect(await k.requestOf(x.requestId), x.requestId).toMatchObject({ status: 'DENIED', primary_reason_code: 'USE_CASE_NOT_ACTIVE' });
      const a = await k.approvalOf(x.requestId);
      if (a) expect(a).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'LIFECYCLE' });
      else expect((await k.taskOf(x.requestId))!.status).toBe('INVALIDATED');
    }
    expect((await k.requestOf(executed.requestId))!.status).toBe('EXECUTED');
    expect((await k.approvalOf(executed.requestId))!.status).toBe('CONSUMED');
    expect(await k.refundRows()).toBe(rows);
    expect((await h.owner<{ version: number; status: string }>('select version, status from use_cases where id = $1', [GOV.useCase]))[0]).toEqual({ version: v0 + 1, status: 'SUSPENDED' });
    // R5.5: every new request from an agent of the use case is denied USE_CASE_NOT_ACTIVE.
    expect((await h.post(k.refundBody(), { ref: await h.ref() })).json).toMatchObject({ decision: 'DENY', primary_reason_code: 'USE_CASE_NOT_ACTIVE' });
    // The reason, acting user, previous and new status are audited (R27.19).
    const ev = (await h.owner<{ actor_id: string; payload_summary: any }>(`select actor_id, payload_summary from audit_events where action = 'USE_CASE_LIFECYCLE_CHANGED' order by seq desc limit 1`))[0]!;
    expect(ev.actor_id).toBe(GOV.acct.admin);
    expect(ev.payload_summary).toMatchObject({ previous_status: 'ACTIVE', new_status: 'SUSPENDED', reason: 'Pause the whole use case' });

    const back = await g.apply((d) => { d.use_cases[0].status = 'ACTIVE'; }, { reason: 'Cleared' });
    expect(back.status).toBe(200);
    for (const x of [awaiting, authorized, blocked]) expect((await k.requestOf(x.requestId))!.status, 'resume restores nothing').toBe('DENIED');
    expect((await k.execute(authorized.requestId, authorized.ref)).json).toMatchObject({ status: 'DENIED', primary_reason_code: 'USE_CASE_NOT_ACTIVE' });
    expect((await k.submit()).body.decision).toBe('REQUIRE_APPROVAL'); // a new request, and a new approval, are needed
  });

  it('RETIRED is final, DRAFT is not SUSPENDED, and a status change needs a reason', async () => {
    const draft = await g.apply((d) => { d.use_cases[0].status = 'DRAFT'; });
    expect(draft.status).toBe(200);
    expect((await h.owner<{ status: string }>('select status from use_cases where id = $1', [GOV.useCase]))[0]!.status).toBe('DRAFT');
    expect((await g.apply((d) => { d.use_cases[0].status = 'RETIRED'; })).status).toBe(200);
    const revive = await g.apply((d) => { d.use_cases[0].status = 'ACTIVE'; });
    expect(revive.status).toBe(422);
    expect(revive.json.problems.map((p: any) => p.code)).toContain('INVALID_LIFECYCLE_TRANSITION');
    const cur = await g.config();
    const doc = structuredClone(cur.document);
    doc.use_cases[0].status = 'ACTIVE';
    expect((await k.gov('demo-admin', 'config/apply', { base_config_version: cur.config_version, document: doc })).status).toBe(400);
  });
});
