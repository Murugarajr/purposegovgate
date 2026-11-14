import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

// Configured approval periods (R12.9, R12.10): non-default values, their exact boundaries, and "a restart with different settings
// never rewrites an expiry that is already stored". Server time is controlled with the server-side clock seam.

const T0 = new Date('2026-11-14T10:00:00.000Z');
let current = new Date(T0);
const at = (ms: number) => (current = new Date(T0.getTime() + ms));
const iso = (d: Date | string) => new Date(d).toISOString();
const MIN = 60_000;
const HOUR = 3_600_000;

// "Server A": a 10 minute approval and a 2 hour task. "Server B": a restart with the defaults. "Server C": a restart with other values.
const A = { approvalValidityMs: 10 * MIN, approvalTaskExpiryMs: 2 * HOUR };
let ha: Harness, hb: Harness, hc: Harness;
let ka: ReturnType<typeof refundKit>, kb: ReturnType<typeof refundKit>, kc: ReturnType<typeof refundKit>;
beforeAll(async () => {
  ha = await startHarness({ clock: () => current }, A);
  hb = await startHarness({ clock: () => current });
  hc = await startHarness({ clock: () => current }, { approvalValidityMs: 90 * MIN, approvalTaskExpiryMs: 36 * HOUR });
  ka = refundKit(ha);
  kb = refundKit(hb);
  kc = refundKit(hc);
});
afterAll(async () => {
  await ha.close();
  await hb.close();
  await hc.close();
});

const expiresOf = async (k: typeof ka, table: 'approval_tasks' | 'approvals', requestId: string) =>
  iso((await k.one<{ expires_at: Date }>(`select expires_at from ${table} where request_id = $1`, [requestId]))!.expires_at);

describe('non-default periods', () => {
  it('are used from the start times: task from creation, approval from the APPROVE decision', async () => {
    expect(ha.config.approvalTaskExpiryMs).toBe(2 * HOUR);
    expect(ha.config.approvalValidityMs).toBe(10 * MIN);
    at(0);
    const s = await ka.submit();
    expect(await expiresOf(ka, 'approval_tasks', s.requestId)).toBe(iso(new Date(T0.getTime() + 2 * HOUR)));
    at(30 * MIN);
    expect((await ka.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
    expect(await expiresOf(ka, 'approvals', s.requestId)).toBe(iso(new Date(T0.getTime() + 40 * MIN)));
    expect(await expiresOf(ka, 'approval_tasks', s.requestId)).toBe(iso(new Date(T0.getTime() + 2 * HOUR)));
  });

  it('task boundary at 2 hours: one millisecond before it can be decided, exactly at it is EXPIRED', async () => {
    at(0);
    const early = await ka.submit();
    const late = await ka.submit();
    at(2 * HOUR - 1);
    expect((await ka.decide(early.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: early.digest })).status).toBe(200);
    at(2 * HOUR);
    expect((await ka.decide(late.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: late.digest })).json.error).toBe('APPROVAL_EXPIRED');
    expect((await ka.taskOf(late.requestId))!.status).toBe('EXPIRED');
  });

  it('approval boundary at 10 minutes: one millisecond before it executes, exactly at it is EXPIRED with no refund row', async () => {
    at(0);
    const inTime = await ka.submit();
    const tooLate = await ka.submit();
    at(MIN);
    await ka.decide(inTime.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: inTime.digest });
    await ka.decide(tooLate.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: tooLate.digest });
    at(MIN + 10 * MIN - 1);
    expect((await ka.execute(inTime.requestId, inTime.ref)).json).toMatchObject({ status: 'EXECUTED' });
    at(MIN + 10 * MIN);
    expect((await ka.execute(tooLate.requestId, tooLate.ref)).json).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect(await ka.refundRows(tooLate.requestId)).toBe(0);
  });

  it('a period longer than the default is also exact (36 hours and 90 minutes)', async () => {
    at(0);
    const s = await kc.submit();
    expect(await expiresOf(kc, 'approval_tasks', s.requestId)).toBe(iso(new Date(T0.getTime() + 36 * HOUR)));
    at(36 * HOUR - 1); // still open under server C although the default would have closed it 12 hours ago
    expect((await kc.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
    expect(await expiresOf(kc, 'approvals', s.requestId)).toBe(iso(new Date(T0.getTime() + 36 * HOUR - 1 + 90 * MIN)));
  });
});

describe('a restart with different settings', () => {
  it('never rewrites an expiry that is already stored: existing tasks and approvals keep their original deadline', async () => {
    at(0);
    const pendingTask = await ka.submit(); // created under A: task expires at +2h
    const approved = await ka.submit();
    at(5 * MIN);
    await ka.decide(approved.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: approved.digest }); // approval expires at +15 min
    const taskBefore = await expiresOf(ka, 'approval_tasks', pendingTask.requestId);
    const approvalBefore = await expiresOf(ka, 'approvals', approved.requestId);
    expect(taskBefore).toBe(iso(new Date(T0.getTime() + 2 * HOUR)));
    expect(approvalBefore).toBe(iso(new Date(T0.getTime() + 15 * MIN)));

    // Servers B and C start (or are already running) with other settings and handle traffic on the same data.
    for (const [h, k] of [[hb, kb], [hc, kc]] as const) {
      at(6 * MIN);
      await k.lookup('id', pendingTask.requestId, pendingTask.ref);
      await k.lookup('key', approved.key, approved.ref);
      await h.post(k.refundBody({ idempotency_key: pendingTask.key }), { ref: await h.ref() });
    }
    expect(await expiresOf(kb, 'approval_tasks', pendingTask.requestId)).toBe(taskBefore);
    expect(await expiresOf(kc, 'approvals', approved.requestId)).toBe(approvalBefore);

    // The stored deadline decides, whichever server answers. Under C (90 min approval) the approval is still over at +15 min.
    at(15 * MIN - 1);
    expect((await kb.execute(approved.requestId, approved.ref)).json).toMatchObject({ status: 'EXECUTED' });

    at(0);
    const other = await ka.submit();
    at(7 * MIN);
    await ka.decide(other.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: other.digest }); // expires +17 min
    at(17 * MIN); // the stored expiry; server C's 90 minutes must not extend it
    expect((await kc.execute(other.requestId, other.ref)).json).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });

    // The unapproved task: server B's 24 hours must not extend A's 2 hours.
    at(2 * HOUR);
    expect((await kb.decide(pendingTask.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: pendingTask.digest })).json.error).toBe('APPROVAL_EXPIRED');
  });

  it('applies the new settings only to tasks and approvals created afterwards', async () => {
    at(0);
    const fromB = await kb.submit();
    expect(await expiresOf(kb, 'approval_tasks', fromB.requestId)).toBe(iso(new Date(T0.getTime() + 24 * HOUR)));
    const fromA = await ka.submit();
    expect(await expiresOf(ka, 'approval_tasks', fromA.requestId)).toBe(iso(new Date(T0.getTime() + 2 * HOUR)));
  });
});
