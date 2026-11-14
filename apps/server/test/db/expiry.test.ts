import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVAL_TASK_TTL_MS, APPROVAL_VALIDITY_MS } from '../../src/approvals/approvals';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

// Expiry (R12.9, R12.10, R31.13, R31.15). MVP defaults accepted at the S2 closeout:
//   task expiry      = the creating transaction's server time + 24 hours   (APPROVAL_TASK_TTL_MS)
//   approval validity = the APPROVE transaction's server time + 60 minutes (APPROVAL_VALIDITY_MS)
// A period ends the instant `expires_at <= server time` (design section 4.5 and R31.13), so at exactly expires_at it is over.
// Server time is controlled here with the server-side clock seam, so the boundary is exact to the millisecond.

const T0 = new Date('2026-11-14T10:00:00.000Z'); // inside the seeded Permission's validity window
let current = new Date(T0);
const at = (ms: number) => (current = new Date(T0.getTime() + ms));
const iso = (d: Date | string) => new Date(d).toISOString();

let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness({ clock: () => current });
  k = refundKit(h);
});
afterAll(async () => h.close());

const expiresOf = async (table: 'approval_tasks' | 'approvals', requestId: string) =>
  iso((await k.one<{ expires_at: Date }>(`select expires_at from ${table} where request_id = $1`, [requestId]))!.expires_at);
async function queueHas(taskId: string, who = 'demo-business-owner') {
  const res = await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks', headers: { cookie: (await k.login(who)).cookie } });
  return (JSON.parse(res.body).tasks as { taskId: string }[]).some((t) => t.taskId === taskId);
}

describe('defaults and start timestamps', () => {
  it('are exactly 24 hours for a task and 60 minutes for an approval', () => {
    expect(APPROVAL_TASK_TTL_MS).toBe(24 * 3600_000);
    expect(APPROVAL_VALIDITY_MS).toBe(60 * 60_000);
  });

  it('the task period starts at the creating transaction\'s server time, and the approval period at the APPROVE time, not the request time', async () => {
    at(0);
    const s = await k.submit({ bodyOverrides: { request_timestamp: '2099-01-01T00:00:00.000Z' } }); // a client time far in the future
    expect(await expiresOf('approval_tasks', s.requestId)).toBe(iso(new Date(T0.getTime() + APPROVAL_TASK_TTL_MS)));
    const created = (await k.one<{ created_at: Date }>('select created_at from approval_tasks where request_id = $1', [s.requestId]))!.created_at;
    expect(iso(created)).toBe(iso(T0));

    at(10 * 60_000); // ten minutes later
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
    expect(await expiresOf('approvals', s.requestId)).toBe(iso(new Date(T0.getTime() + 10 * 60_000 + APPROVAL_VALIDITY_MS))); // decision time + 60 min
    expect(await expiresOf('approval_tasks', s.requestId)).toBe(iso(new Date(T0.getTime() + APPROVAL_TASK_TTL_MS))); // the task's own period is untouched
    const decided = (await k.one<{ decided_at: Date }>('select decided_at from approval_tasks where request_id = $1', [s.requestId]))!.decided_at;
    expect(iso(decided)).toBe(iso(new Date(T0.getTime() + 10 * 60_000)));
  });
});

describe('the task boundary', () => {
  it('one millisecond before expiry the task is listed and can be decided; at exactly expiry it is neither, and EXPIRED is recorded', async () => {
    at(0);
    const early = await k.submit();
    const late = await k.submit();
    const limit = APPROVAL_TASK_TTL_MS;

    at(limit - 1);
    expect(await queueHas(early.taskId)).toBe(true);
    expect((await k.decide(early.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: early.digest })).status).toBe(200);

    at(limit); // exactly expires_at: the period is over (expires_at <= now)
    expect(await queueHas(late.taskId)).toBe(false);
    const d = await k.decide(late.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: late.digest });
    expect(d.json.error).toBe('APPROVAL_EXPIRED');
    expect((await k.taskOf(late.requestId))!.status).toBe('EXPIRED');
    expect(await k.requestOf(late.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect(await k.approvalOf(late.requestId)).toBeUndefined();
    at(limit + 1);
    expect((await k.decide(late.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: late.digest })).json.error).toBe('APPROVAL_EXPIRED');
  });
});

describe('the approval boundary', () => {
  it('one millisecond before expiry the approved refund executes; at exactly expiry it does not: EXPIRED, the approval EXPIRED, no refund row', async () => {
    at(0);
    const inTime = await k.submit();
    const tooLate = await k.submit();
    at(5 * 60_000);
    await k.decide(inTime.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: inTime.digest });
    await k.decide(tooLate.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: tooLate.digest });
    const limit = 5 * 60_000 + APPROVAL_VALIDITY_MS;

    at(limit - 1);
    const ok = await k.execute(inTime.requestId, inTime.ref);
    expect(ok.json).toMatchObject({ status: 'EXECUTED', replay: false });
    expect(await k.refundRows(inTime.requestId)).toBe(1);

    at(limit); // exactly the approval's expires_at
    const late = await k.execute(tooLate.requestId, tooLate.ref);
    expect(late.json).toMatchObject({ decision: 'DENY', status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect((await k.approvalOf(tooLate.requestId))!.status).toBe('EXPIRED');
    expect(await k.requestOf(tooLate.requestId)).toMatchObject({ status: 'EXPIRED' });
    expect(await k.refundRows(tooLate.requestId)).toBe(0);
  });
});

describe('expiry is never extended', () => {
  it('status lookups, matching retries, early execute attempts, queue views and refused or failed decisions leave both periods exactly as they were', async () => {
    at(0);
    const s = await k.submit();
    const task0 = await expiresOf('approval_tasks', s.requestId);

    for (let i = 1; i <= 5; i++) {
      at(i * 60_000);
      await k.lookup('id', s.requestId, s.ref);
      await k.lookup('key', s.key, s.ref);
      await h.post(k.refundBody({ idempotency_key: s.key }), { ref: await h.ref() }); // a matching retry on a refreshed session
      await k.execute(s.requestId, s.ref); // HUMAN_APPROVAL_REQUIRED
      await queueHas(s.taskId);
      await k.decide(s.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: s.digest }); // refused
      await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: 'f'.repeat(64) }); // refused (digest)
    }
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    try {
      expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(503); // failed
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(await expiresOf('approval_tasks', s.requestId)).toBe(task0);

    at(6 * 60_000);
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
    const approval0 = await expiresOf('approvals', s.requestId);
    expect(approval0).toBe(iso(new Date(T0.getTime() + 6 * 60_000 + APPROVAL_VALIDITY_MS)));

    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    try {
      for (let i = 7; i <= 12; i++) {
        at(i * 60_000);
        expect((await k.execute(s.requestId, s.ref)).status).toBe(503); // transient rollbacks, request stays AUTHORIZED
      }
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    for (let i = 13; i <= 20; i++) {
      at(i * 60_000);
      await k.lookup('id', s.requestId, s.ref);
      await h.post(k.refundBody({ idempotency_key: s.key }), { ref: await h.ref() });
    }
    expect(await expiresOf('approvals', s.requestId)).toBe(approval0);
    expect(await expiresOf('approval_tasks', s.requestId)).toBe(task0);

    // ...so the original deadline still binds, however many times it was polled or retried.
    at(6 * 60_000 + APPROVAL_VALIDITY_MS);
    expect((await k.execute(s.requestId, s.ref)).json).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect(await k.refundRows(s.requestId)).toBe(0);
  });

  it('the database itself refuses to move an expiry: the application role has no privilege, and even a privileged connection hits the guard', async () => {
    at(0);
    const s = await k.authorized();
    const priv = await h.owner<{ t: boolean; a: boolean }>(
      `select has_column_privilege('pgg_app','pgg.approval_tasks','expires_at','UPDATE') t, has_column_privilege('pgg_app','pgg.approvals','expires_at','UPDATE') a`,
    );
    expect(priv[0]).toEqual({ t: false, a: false });
    for (const sqlText of [
      `update approval_tasks set expires_at = expires_at + interval '1 day' where request_id = '${s.requestId}'`,
      `update approvals set expires_at = expires_at + interval '1 day' where request_id = '${s.requestId}'`,
    ]) {
      await expect(h.owner(sqlText)).rejects.toMatchObject({ code: 'PGG03' });
    }
    expect(await expiresOf('approvals', s.requestId)).toBe(iso(new Date(T0.getTime() + APPROVAL_VALIDITY_MS)));
  });

  it('nothing the agent holds can move it: the agent never writes an expiry, and a client timestamp is stored as request data only (R31.15)', async () => {
    at(0);
    const wayLater = await k.submit({ bodyOverrides: { request_timestamp: '2200-01-01T00:00:00.000Z' } });
    const wayEarlier = await k.submit({ bodyOverrides: { request_timestamp: '2001-01-01T00:00:00.000Z' } });
    expect(await expiresOf('approval_tasks', wayLater.requestId)).toBe(await expiresOf('approval_tasks', wayEarlier.requestId));
    const stored = await k.one<{ client_timestamp: Date }>('select client_timestamp from action_requests where id = $1', [wayLater.requestId]);
    expect(iso(stored!.client_timestamp)).toBe('2200-01-01T00:00:00.000Z');
  });
});
