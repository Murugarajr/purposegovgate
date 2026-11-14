import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepOnce } from '../../src/governance/sweeper';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

// D6: the "expiry reached, recording pending" label is DISPLAY ONLY. It is derived from the stored expires_at and SERVER time, it sits
// beside (never in place of) the stored status, it never claims the sweeper has recorded anything, and it never extends validity.
// Later than every other test file's clock, so these are the newest requests and appear in the (newest 50) list. Inside the Permission window (to 2030).
const T0 = new Date('2026-12-20T10:00:00.000Z');
let current = new Date(T0);
const at = (ms: number) => (current = new Date(T0.getTime() + ms));
const HOUR = 3_600_000;
let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness({ clock: () => current });
  k = refundKit(h);
});
afterAll(async () => {
  at(30 * HOUR);
  await sweepOnce({ db: h.db, clock: () => current }, 1000);
  await h.close();
});
const row = async (id: string, who = 'demo-admin') => {
  const r = await k.api(who, 'GET', '/api/v1/requests');
  expect(r.status).toBe(200);
  return (r.json.requests as any[]).find((x) => x.id === id);
};

describe('the expiry label', () => {
  it('is unreached before expiry, reached exactly at it while the STORED status is still unchanged, and gone once the sweeper has really recorded EXPIRED', async () => {
    at(0);
    const s = await k.submit();
    expect(await row(s.requestId)).toMatchObject({ status: 'AWAITING_APPROVAL', expiry: { kind: 'TASK', reached: false } });
    const expiresAt = (await row(s.requestId)).expiry.expiresAt;
    at(24 * HOUR - 1);
    expect((await row(s.requestId)).expiry.reached).toBe(false);
    at(24 * HOUR);
    const shown = await row(s.requestId);
    expect(shown.status).toBe('AWAITING_APPROVAL'); // still what is recorded: the label does not rewrite it
    expect(shown.expiry).toMatchObject({ kind: 'TASK', reached: true, expiresAt });
    // The label grants nothing: the task is expired for every decision, regardless of what the list shows.
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).json.error).toBe('APPROVAL_EXPIRED');
    await sweepOnce({ db: h.db, clock: () => current }, 1000);
    const after = await row(s.requestId);
    expect(after).toMatchObject({ status: 'EXPIRED', expiry: null });
  });

  it('a request waiting on its approval shows the approval period, which starts at APPROVE and is never extended by looking at it', async () => {
    at(0);
    const a = await k.submit();
    at(10 * 60_000);
    await k.decide(a.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: a.digest });
    const first = (await row(a.requestId)).expiry;
    expect(first).toMatchObject({ kind: 'APPROVAL', reached: false });
    expect(new Date(first.expiresAt).getTime()).toBe(T0.getTime() + 10 * 60_000 + 60 * 60_000);
    for (let i = 0; i < 5; i++) {
      at(20 * 60_000 + i * 60_000);
      await row(a.requestId);
      await k.lookup('id', a.requestId, a.ref);
    }
    expect((await row(a.requestId)).expiry.expiresAt).toBe(first.expiresAt);
    at(10 * 60_000 + 60 * 60_000);
    expect((await row(a.requestId)).expiry.reached).toBe(true);
  });

  it('is absent for finished requests, and the timeline carries it too; a requester sees the label for their own request', async () => {
    at(0);
    const done = await k.authorized();
    expect((await k.execute(done.requestId, done.ref)).json.status).toBe('EXECUTED');
    expect((await row(done.requestId)).expiry).toBeNull();
    const open = await k.submit();
    const t = await k.api('demo-admin', 'GET', `/api/v1/requests/${open.requestId}/timeline`);
    expect(t.json.request.expiry).toMatchObject({ kind: 'TASK', reached: false });
    expect((await row(open.requestId, 'demo-requester')).expiry.kind).toBe('TASK');
  });
});
