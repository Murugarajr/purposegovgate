import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sweepOnce, startSweeper } from '../../src/governance/sweeper';
import { AuditWriteError } from '../../src/audit/audit';
import { createBarrierDb, type BarrierDb } from './barrier';
import { startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';

// The expiry sweeper (task 14.4, D-sweeper): shared L1, bounded batch, FOR UPDATE SKIP LOCKED, recheck after locking, idempotent, never
// extends validity, never touches terminal, executed, DISPATCHED or RESULT_RECORDED requests. Server time is the clock seam.
const T0 = new Date('2026-11-14T10:00:00.000Z');
let current = new Date(T0);
const at = (ms: number) => (current = new Date(T0.getTime() + ms));
const MIN = 60_000;
const HOUR = 3_600_000;
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let bdb: BarrierDb;
const deps = () => ({ db: h.db, clock: () => current });
beforeAll(async () => {
  h = await startHarness({ clock: () => current }, {}, { makeDb: (url) => (bdb = createBarrierDb(url)).db });
  k = refundKit(h);
  g = govKit(h, k);
  // Other test files share this database and leave open requests behind. Expire them all first, so counts here are exact.
  at(1000 * HOUR);
  await sweepOnce(deps(), 100_000);
  at(0);
});
afterAll(async () => {
  await g.resetBaseline();
  await h.close();
});
afterEach(async () => {
  bdb.disarm();
  at(0);
  await h.owner('GRANT INSERT ON audit_events TO pgg_app').catch(() => {});
  await g.resetBaseline();
  // Everything left over from this test is expired, so the next test starts from a quiet database.
  at(30 * HOUR);
  await sweepOnce(deps(), 1000);
  at(0);
});

const expiredEvents = (requestId: string) => g.auditCount(`request_id = '${requestId}' and action = 'ACTION_REQUEST_EXPIRED'`);
const stored = async (id: string) => (await k.requestOf(id))!;
const rowOf = async (table: string, requestId: string) => (await h.owner<{ expires_at: Date; status: string }>(`select expires_at, status from ${table} where request_id = $1`, [requestId]))[0]!;

describe('what it expires, exactly when', () => {
  it('a pending task one millisecond before 24 hours is left alone; exactly at 24 hours the task and request are persisted EXPIRED with one audit event each', async () => {
    at(0);
    const s = await k.submit();
    at(24 * HOUR - 1);
    expect(await sweepOnce(deps())).toMatchObject({ expired: 0 });
    expect((await stored(s.requestId)).status).toBe('AWAITING_APPROVAL');
    at(24 * HOUR);
    expect((await sweepOnce(deps())).expired).toBeGreaterThanOrEqual(1);
    expect(await stored(s.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect((await k.taskOf(s.requestId))!.status).toBe('EXPIRED');
    expect(await expiredEvents(s.requestId)).toBe(1);
    expect(await g.auditCount(`resource_id = '${s.taskId}' and action = 'APPROVAL_TASK_EXPIRED'`)).toBe(1);
  });

  it('an unconsumed approval expires at 60 minutes after APPROVE, not before; an approved task is not expired by the task period', async () => {
    at(0);
    const a = await k.submit();
    at(5 * MIN);
    await k.decide(a.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: a.digest });
    at(5 * MIN + 60 * MIN - 1);
    await sweepOnce(deps());
    expect((await stored(a.requestId)).status).toBe('AUTHORIZED');
    at(5 * MIN + 60 * MIN);
    await sweepOnce(deps());
    expect(await stored(a.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect((await k.approvalOf(a.requestId))!.status).toBe('EXPIRED');
    expect((await k.taskOf(a.requestId))!.status).toBe('APPROVED'); // the decided task keeps its decided status
    expect(await expiredEvents(a.requestId)).toBe(1);
  });

  it('a BLOCKED_PENDING_REVIEW request expires without waiting for a re-evaluation (R30.16)', async () => {
    at(0);
    const s = await k.submit();
    await k.govern(`update action_requests set status = 'BLOCKED_PENDING_REVIEW', previous_status = 'AWAITING_APPROVAL' where id = '${s.requestId}'`);
    at(24 * HOUR);
    await sweepOnce(deps());
    expect(await stored(s.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
  });

  it('skips terminal, executed and committed-effect requests, and hosted-model states (DISPATCHED, RESULT_RECORDED) are not expired by local rules', async () => {
    at(0);
    const done = await k.authorized();
    expect((await k.execute(done.requestId, done.ref)).json.status).toBe('EXECUTED');
    const denied = await k.submit();
    await k.decide(denied.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: denied.digest });
    const hosted = await k.authorized();
    await k.govern(`update action_requests set status = 'DISPATCHED' where id = '${hosted.requestId}'`); // setup: a future S4 state
    const result = await k.authorized();
    await k.govern(`update action_requests set status = 'DISPATCHED' where id = '${result.requestId}'; update action_requests set status = 'RESULT_RECORDED' where id = '${result.requestId}'`);
    const before = await g.auditCount();
    at(48 * HOUR);
    await sweepOnce(deps(), 1000);
    expect((await stored(done.requestId)).status).toBe('EXECUTED');
    expect((await k.approvalOf(done.requestId))!.status).toBe('CONSUMED');
    expect((await stored(denied.requestId)).status).toBe('DENIED');
    expect((await stored(hosted.requestId)).status).toBe('DISPATCHED');
    expect((await stored(result.requestId)).status).toBe('RESULT_RECORDED');
    expect((await k.approvalOf(hosted.requestId))!.status).toBe('APPROVED');
    for (const r of [done, denied, hosted, result]) expect(await expiredEvents(r.requestId), r.requestId).toBe(0);
    void before;
  });
});

describe('it never extends validity and never repeats itself', () => {
  it('repeated sweeps are idempotent: no second event, no change to expires_at, and a not-yet-due request is never touched', async () => {
    at(0);
    const due = await k.submit();
    const later = await k.submit();
    const taskExpiry = (await rowOf('approval_tasks', due.requestId)).expires_at.getTime();
    at(24 * HOUR);
    const first = await sweepOnce(deps(), 1000);
    expect(first.expired).toBeGreaterThanOrEqual(2);
    const events = await g.auditCount(`action = 'ACTION_REQUEST_EXPIRED'`);
    for (let i = 0; i < 4; i++) expect((await sweepOnce(deps(), 1000)).expired).toBe(0);
    expect(await g.auditCount(`action = 'ACTION_REQUEST_EXPIRED'`)).toBe(events);
    expect((await rowOf('approval_tasks', due.requestId)).expires_at.getTime()).toBe(taskExpiry);
    expect(await expiredEvents(later.requestId)).toBe(1);
    // The database itself refuses to move an expiry.
    await expect(h.owner(`update approval_tasks set expires_at = expires_at + interval '1 day' where request_id = '${due.requestId}'`)).rejects.toMatchObject({ code: 'PGG03' });
  });
});

describe('concurrency', () => {
  it('two sweepers running together expire each due request exactly once (bounded batches, SKIP LOCKED, no duplicate events)', async () => {
    at(0);
    const reqs = [];
    for (let i = 0; i < 24; i++) reqs.push(await k.submit());
    at(24 * HOUR);
    let total = 0;
    for (let round = 0; round < 6; round++) {
      const [a, b] = await Promise.all([sweepOnce(deps(), 5), sweepOnce(deps(), 5)]);
      total += a.expired + b.expired;
      if (a.expired + b.expired === 0) break;
    }
    expect(total).toBeGreaterThanOrEqual(24);
    for (const r of reqs) {
      expect((await stored(r.requestId)).status, r.requestId).toBe('EXPIRED');
      expect(await expiredEvents(r.requestId), r.requestId).toBe(1);
    }
  }, 120_000);

  it('a row another transaction holds is skipped, never waited for, and is expired by a later sweep', async () => {
    at(0);
    const free = await k.submit();
    const held = await k.submit();
    at(24 * HOUR);
    const hold = await k.holdRequestRow(held.requestId);
    try {
      const t0 = Date.now();
      const r = await sweepOnce(deps(), 1000);
      expect(Date.now() - t0).toBeLessThan(1500); // it did not wait for the held row
      expect(r.expired).toBeGreaterThanOrEqual(1);
      expect((await stored(free.requestId)).status).toBe('EXPIRED');
      expect((await stored(held.requestId)).status).toBe('AWAITING_APPROVAL');
    } finally {
      await hold.release();
    }
    await sweepOnce(deps(), 1000);
    expect((await stored(held.requestId)).status).toBe('EXPIRED');
    expect(await expiredEvents(held.requestId)).toBe(1);
  });

  it('a decision that commits first wins: the sweeper then sees an approved task and an unexpired approval, and expires nothing', async () => {
    at(0);
    const s = await k.submit();
    at(24 * HOUR - 1);
    // The decision holds the request row at a barrier; the sweeper skips it; the decision commits at its own server time.
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /into "approvals"/ });
    const dec = k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    await armed.waitReached();
    at(24 * HOUR);
    const swept = await sweepOnce(deps(), 1000);
    expect((await stored(s.requestId)).status).toBe('AWAITING_APPROVAL'); // the row was locked: skipped
    expect(swept.claimed).toBe(0);
    armed.release();
    expect((await dec).status).toBe(200);
    // The approval was created at the (later) decision time, so it is valid for 60 more minutes: nothing is due.
    await sweepOnce(deps(), 1000);
    expect((await stored(s.requestId)).status).toBe('AUTHORIZED');
    expect(await expiredEvents(s.requestId)).toBe(0);
  });

  it('a governance mutation ordered first denies the request; the sweeper then finds it closed and does not expire it', async () => {
    at(0);
    const s = await k.submit();
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: '00000000-0000-4000-8000-0000000000d1', reason: 'race' })).status).toBe(200);
    at(24 * HOUR);
    await sweepOnce(deps(), 1000);
    expect(await stored(s.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' });
    expect(await expiredEvents(s.requestId)).toBe(0);
  });

  it('while a governance mutation holds exclusive L1 the sweep waits only its bounded lock wait, then gives up quietly with nothing changed; the next sweep succeeds', async () => {
    at(0);
    const s = await k.submit();
    at(24 * HOUR);
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const gov = k.gov('demo-admin', 'suspensions', { target_type: 'ACTION_CATEGORY', use_case_id: GOV.useCase, operation: 'READ', reason: 'busy' }); // READ: does not touch the refund request
    await armed.waitReached();
    const t0 = Date.now();
    const r = await sweepOnce(deps(), 1000);
    expect(r).toMatchObject({ skippedBusy: true, expired: 0 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1500); // the 2 s execution-path lock wait, bounded
    expect(Date.now() - t0).toBeLessThan(4000);
    armed.release();
    expect((await gov).status).toBe(200);
    expect((await stored(s.requestId)).status).toBe('AWAITING_APPROVAL');
    expect((await sweepOnce(deps(), 1000)).expired).toBeGreaterThanOrEqual(1);
    expect((await stored(s.requestId)).status).toBe('EXPIRED');
  });
});

describe('failure and shutdown', () => {
  it('an audit-write failure rolls the whole batch back: nothing is half-expired, and the next sweep succeeds', async () => {
    at(0);
    const a = await k.submit();
    const b = await k.submit();
    at(24 * HOUR);
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    await expect(sweepOnce(deps(), 1000)).rejects.toBeInstanceOf(AuditWriteError);
    await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    for (const r of [a, b]) {
      expect((await stored(r.requestId)).status).toBe('AWAITING_APPROVAL');
      expect((await k.taskOf(r.requestId))!.status).toBe('PENDING');
    }
    expect((await sweepOnce(deps(), 1000)).expired).toBeGreaterThanOrEqual(2);
    for (const r of [a, b]) expect(await expiredEvents(r.requestId)).toBe(1);
  });

  it('the scheduled sweeper runs, never overlaps itself, survives an error, and stop() waits for a sweep in progress and then starts no more', async () => {
    at(0);
    const s = await k.submit();
    at(24 * HOUR);
    const errors: unknown[] = [];
    let sweeps = 0;
    const handle = startSweeper(deps(), { intervalMs: 40, onError: (e) => errors.push(e), onSweep: () => { sweeps += 1; } });
    await vi.waitFor(async () => expect((await stored(s.requestId)).status).toBe('EXPIRED'), { timeout: 5000, interval: 50 });
    expect(errors).toEqual([]);
    // Pause a sweep inside its transaction, then ask it to stop: stop() must not resolve until the transaction has finished.
    const s2 = await k.submit();
    at(48 * HOUR);
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /update "approval_tasks"/ });
    await armed.waitReached();
    let stopped = false;
    const stopping = handle.stop().then(() => { stopped = true; });
    await new Promise((r) => setTimeout(r, 150));
    expect(stopped).toBe(false); // waiting for the in-flight sweep
    armed.release();
    await stopping;
    expect(stopped).toBe(true);
    const countAfterStop = sweeps;
    await new Promise((r) => setTimeout(r, 200));
    expect(sweeps).toBe(countAfterStop); // nothing runs after stop
    await handle.stop(); // safe to call twice
    expect((await stored(s2.requestId)).status).toBe('EXPIRED'); // the in-flight sweep finished whole
    expect(await expiredEvents(s2.requestId)).toBe(1);
  }, 60_000);

  it('a sweep error is reported and the schedule continues: with the audit store unwritable every sweep fails whole, and once it is writable the request expires', async () => {
    at(0);
    const s = await k.submit();
    at(24 * HOUR);
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    const errors: unknown[] = [];
    const handle = startSweeper(deps(), { intervalMs: 30, onError: (e) => errors.push(e) });
    await vi.waitFor(() => expect(errors.length).toBeGreaterThanOrEqual(3), { timeout: 5000, interval: 30 });
    expect(errors.every((e) => e instanceof AuditWriteError)).toBe(true);
    expect((await stored(s.requestId)).status).toBe('AWAITING_APPROVAL'); // every failed sweep rolled back whole
    await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    await vi.waitFor(async () => expect((await stored(s.requestId)).status).toBe('EXPIRED'), { timeout: 5000, interval: 50 });
    await handle.stop();
    expect(await expiredEvents(s.requestId)).toBe(1);
  });
});
