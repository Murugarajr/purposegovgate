import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, expectNoProtectedData, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
afterAll(async () => h.close());

describe('10.1 intake routes a refund to an approval task', () => {
  it('REQUIRE_APPROVAL: AWAITING_APPROVAL, one PENDING task bound to the digest and routed to the Business Owner, and nothing executed', async () => {
    const s = await k.submit();
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ decision: 'REQUIRE_APPROVAL', status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED', next_action: 'AWAIT_APPROVAL' });
    const task = await k.taskOf(s.requestId);
    expect(task).toMatchObject({ status: 'PENDING', required_role: 'BUSINESS_OWNER' });
    const req = await k.one<{ request_digest: Buffer; requester_account_id: string }>('select request_digest, requester_account_id from action_requests where id = $1', [s.requestId]);
    expect(Buffer.from(task!.request_digest).equals(Buffer.from(req!.request_digest))).toBe(true);
    const owner = await k.one<{ username: string }>(
      `select a.username from use_case_owners o join accounts a on a.id = o.account_id join agents ag on ag.use_case_id = o.use_case_id where o.role = $1 limit 1`, ['BUSINESS_OWNER'],
    );
    expect(owner!.username).toBe('demo-business-owner');
    expect(await k.refundRows(s.requestId)).toBe(0);
    expect(await k.count('select count(*) n from approvals where request_id = $1', [s.requestId])).toBe(0);
    const actions = (await h.owner<{ action: string }>('select action from audit_events where request_id = $1 order by seq', [s.requestId])).map((x) => x.action);
    expect(actions).toEqual(['ACTION_REQUESTED', 'POLICY_EVALUATED', 'APPROVAL_TASK_CREATED']);
  });

  it('R12.23: if the task cannot be created the whole intake rolls back and returns a response-only error', async () => {
    const key = k.newKey();
    const before = await k.count('select count(*) n from action_requests');
    await h.owner('REVOKE INSERT ON approval_tasks FROM pgg_app');
    let r;
    try {
      r = await h.post(k.refundBody({ idempotency_key: key }), { ref: await h.ref() });
    } finally {
      await h.owner('GRANT INSERT ON approval_tasks TO pgg_app');
    }
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(r.json?.status).toBeUndefined();
    expect(await k.count('select count(*) n from action_requests')).toBe(before);
    expect(await k.count('select count(*) n from idempotency_mappings where idempotency_key = $1', [key])).toBe(0);
  });

  it('a matching retry while waiting returns the current status with no receipt, and creates no second task', async () => {
    const s = await k.submit();
    const again = await h.post(k.refundBody({ idempotency_key: s.key }), { ref: s.ref });
    expect(again.json).toMatchObject({ request_id: s.requestId, status: 'AWAITING_APPROVAL', replay: true });
    expect(again.json.receipt).toBeUndefined();
    expect(await k.count('select count(*) n from approval_tasks where request_id = $1', [s.requestId])).toBe(1);
  });
});

describe('10.1 decisions: requester separation and eligibility (R33.2 order)', () => {
  it('the Requester cannot approve their own request: REQUESTER_CANNOT_APPROVE, audited, and the task stays PENDING', async () => {
    const s = await k.submit();
    const before = await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'APPROVAL_DECISION_REJECTED'`, [s.requestId]);
    const d = await k.decide(s.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: s.digest });
    expect(d.status).toBe(403);
    expect(d.json.error).toBe('REQUESTER_CANNOT_APPROVE');
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    expect((await k.requestOf(s.requestId))!.status).toBe('AWAITING_APPROVAL');
    expect(await k.approvalOf(s.requestId)).toBeUndefined();
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'APPROVAL_DECISION_REJECTED' and reason_code = 'REQUESTER_CANNOT_APPROVE'`, [s.requestId])).toBe(before + 1);
  });

  it('a user without the required owner role gets APPROVER_NOT_ELIGIBLE, audited, with nothing changed', async () => {
    const s = await k.submit();
    for (const who of ['demo-data-owner', 'demo-admin', 'demo-reviewer', 'demo-auditor']) {
      const d = await k.decide(s.taskId, who, { decision: 'APPROVE', request_digest: s.digest });
      expect(d.status, who).toBe(403);
      expect(d.json.error, who).toBe('APPROVER_NOT_ELIGIBLE');
    }
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and reason_code = 'APPROVER_NOT_ELIGIBLE'`, [s.requestId])).toBe(4);
  });

  it('an Agent principal presenting its integration key gets APPROVER_NOT_ELIGIBLE and is recorded (R12.5)', async () => {
    const s = await k.submit();
    const res = await h.app.inject({
      method: 'POST', url: `/api/v1/approval-tasks/${s.taskId}/decision`,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${h.secrets.integrationKey}` },
      payload: JSON.stringify({ decision: 'APPROVE', request_digest: s.digest }),
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error).toBe('APPROVER_NOT_ELIGIBLE');
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    expect(await k.count(`select count(*) n from audit_events where resource_id = $1 and actor_type = 'AGENT' and reason_code = 'APPROVER_NOT_ELIGIBLE'`, [s.taskId])).toBe(1);
  });

  it('unauthenticated, CSRF-less and malformed decisions are refused before any evaluation', async () => {
    const s = await k.submit();
    const anon = await h.app.inject({ method: 'POST', url: `/api/v1/approval-tasks/${s.taskId}/decision`, headers: { origin: 'http://localhost:4000', 'content-type': 'application/json' }, payload: '{}' });
    expect(anon.statusCode).toBe(401);
    const { cookie } = await k.login('demo-business-owner');
    const noCsrf = await h.app.inject({ method: 'POST', url: `/api/v1/approval-tasks/${s.taskId}/decision`, headers: { origin: 'http://localhost:4000', 'content-type': 'application/json', cookie }, payload: JSON.stringify({ decision: 'APPROVE', request_digest: s.digest }) });
    expect(noCsrf.statusCode).toBe(403);
    for (const bad of [{}, { decision: 'MAYBE', request_digest: s.digest }, { decision: 'APPROVE', request_digest: 'abc' }, { decision: 'APPROVE', request_digest: s.digest, approver_id: 'x' }]) {
      expect((await k.decide(s.taskId, 'demo-business-owner', bad)).status).toBe(400);
    }
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
  });

  it('a decision echoing the wrong digest gets APPROVAL_REQUEST_MISMATCH', async () => {
    const s = await k.submit();
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: 'a'.repeat(64) });
    expect(d.json.error).toBe('APPROVAL_REQUEST_MISMATCH');
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
  });

  it('an unknown task id is 404 and says nothing else', async () => {
    const d = await k.decide('00000000-0000-4000-8000-0000000000aa', 'demo-business-owner', { decision: 'APPROVE', request_digest: 'a'.repeat(64) });
    expect(d.status).toBe(404);
    expect(d.json).toEqual({ error: 'not_found' });
  });
});

describe('10.1 accepted decisions', () => {
  it('APPROVE: task APPROVED, an Approval bound to the digest, the request AUTHORIZED, the approver taken from the session', async () => {
    const s = await k.submit();
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest, comment: 'ok' });
    expect(d.status).toBe(200);
    expect(d.json).toMatchObject({ decision: 'APPROVED', request_status: 'AUTHORIZED' });
    const approval = await k.approvalOf(s.requestId);
    const owner = await k.one<{ id: string }>(`select id from accounts where username = 'demo-business-owner'`);
    expect(approval).toMatchObject({ status: 'APPROVED', approver_account_id: owner!.id });
    expect(new Date(approval!.expires_at).getTime()).toBeGreaterThan(Date.now());
    const task = await k.taskOf(s.requestId);
    expect(task!.status).toBe('APPROVED');
    expect((await k.requestOf(s.requestId))).toMatchObject({ status: 'AUTHORIZED', previous_status: 'AWAITING_APPROVAL' });
    expect(await k.refundRows(s.requestId)).toBe(0); // approving is not executing
    const ev = await k.one<{ actor_id: string; payload_summary: Record<string, unknown> }>(`select actor_id, payload_summary from audit_events where request_id = $1 and action = 'APPROVAL_DECIDED'`, [s.requestId]);
    expect(ev!.actor_id).toBe(owner!.id);
    expect(JSON.stringify(ev!.payload_summary)).not.toContain('ok'); // the free-text comment is never stored in evidence
  });

  it('REJECT: the task is REJECTED and the request DENIED with APPROVAL_NOT_GRANTED, with no Approval', async () => {
    const s = await k.submit();
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: s.digest });
    expect(d.json).toMatchObject({ decision: 'REJECTED', request_status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED' });
    expect((await k.taskOf(s.requestId))!.status).toBe('REJECTED');
    expect(await k.requestOf(s.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED' });
    expect(await k.approvalOf(s.requestId)).toBeUndefined();
    const retry = await h.post(k.refundBody({ idempotency_key: s.key }), { ref: s.ref });
    expect(retry.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED', replay: true });
  });

  it('a second decision on a decided task gets APPROVAL_TASK_NOT_PENDING', async () => {
    const s = await k.submit();
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
    const again = await k.decide(s.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: s.digest });
    expect(again.json.error).toBe('APPROVAL_TASK_NOT_PENDING');
    expect((await k.requestOf(s.requestId))!.status).toBe('AUTHORIZED');
  });

  it('APPROVE is blocked when a parameter cannot be shown to the approver (R12.19), but REJECT is allowed', async () => {
    const s = await k.submit({ params: { ssn_like_field: 'REDACTED-VALUE-001' } });
    expect(s.status).toBe(200);
    const a = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    expect(a.json.error).toBe('APPROVAL_PARAMETERS_NOT_VISIBLE');
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    const r = await k.decide(s.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: s.digest });
    expect(r.status).toBe(200);
  });

  it('an expired task is rejected with APPROVAL_EXPIRED, and EXPIRED is recorded for the task and the request (R31.13)', async () => {
    const s = await k.submit();
    await k.govern(`update approval_tasks set expires_at = now() - interval '1 minute' where id = '${s.taskId}'`);
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    expect(d.json.error).toBe('APPROVAL_EXPIRED');
    expect((await k.taskOf(s.requestId))!.status).toBe('EXPIRED');
    expect(await k.requestOf(s.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect(await k.approvalOf(s.requestId)).toBeUndefined();
    const again = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    expect(again.json.error).toBe('APPROVAL_EXPIRED');
  });

  it('an invalidated task is rejected with APPROVAL_INVALIDATED', async () => {
    const s = await k.submit();
    await k.govern(`update approval_tasks set status = 'INVALIDATED', invalidation_reason = 'OWNER_CHANGE' where id = '${s.taskId}';
                    update action_requests set status = 'DENIED', previous_status = 'AWAITING_APPROVAL', primary_reason_code = 'APPROVAL_INVALIDATED' where id = '${s.requestId}'`);
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    expect(d.json.error).toBe('APPROVAL_INVALIDATED');
  });

  it('a blocked request answers POLICY_APPLICABILITY_UNKNOWN (precedence: before the requester check)', async () => {
    const s = await k.submit();
    await k.govern(`update action_requests set status = 'BLOCKED_PENDING_REVIEW', previous_status = 'AWAITING_APPROVAL' where id = '${s.requestId}'`);
    const d = await k.decide(s.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: s.digest });
    expect(d.json.error).toBe('POLICY_APPLICABILITY_UNKNOWN');
  });

  it('precedence: an expired task outranks a requester attempt, and a requester outranks a missing role', async () => {
    const a = await k.submit();
    await k.govern(`update approval_tasks set expires_at = now() - interval '1 minute' where id = '${a.taskId}'`);
    expect((await k.decide(a.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: a.digest })).json.error).toBe('APPROVAL_EXPIRED');
    const b = await k.submit();
    expect((await k.decide(b.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: b.digest })).json.error).toBe('REQUESTER_CANNOT_APPROVE'); // the requester holds no role either
  });
});

describe('C-05 concurrency: exactly one winner', () => {
  it('two concurrent APPROVE decisions: one wins, the other gets APPROVAL_TASK_NOT_PENDING, and there is one Approval', async () => {
    const s = await k.submit();
    const [a, b] = await Promise.all([
      k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest }),
      k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest }),
    ]);
    const codes = [a, b].map((x) => (x.status === 200 ? 'WON' : x.json.error)).sort();
    expect(codes).toEqual(['APPROVAL_TASK_NOT_PENDING', 'WON']);
    expect(await k.count('select count(*) n from approvals where request_id = $1', [s.requestId])).toBe(1);
  });

  it('concurrent APPROVE and REJECT: exactly one decision is recorded', async () => {
    const s = await k.submit();
    const [a, b] = await Promise.all([
      k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest }),
      k.decide(s.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: s.digest }),
    ]);
    expect([a.status, b.status].filter((x) => x === 200)).toHaveLength(1);
    expect([a, b].find((x) => x.status !== 200)!.json.error).toBe('APPROVAL_TASK_NOT_PENDING');
    const t = (await k.taskOf(s.requestId))!.status;
    expect(['APPROVED', 'REJECTED']).toContain(t);
  });

  it('APPROVE racing an invalidation (governance first): the decision waits for the exclusive lock, then loses with APPROVAL_INVALIDATED', async () => {
    const s = await k.submit();
    // The helper holds the EXCLUSIVE governance lock for 600 ms, like a real T_govern would, then invalidates and commits.
    const gov = h.owner(`select pg_advisory_xact_lock(5201); set local session_replication_role = replica; select pg_sleep(0.6);
        update approval_tasks set status = 'INVALIDATED', invalidation_reason = 'OWNER_CHANGE' where id = '${s.taskId}';
        update action_requests set status = 'DENIED', previous_status = 'AWAITING_APPROVAL', primary_reason_code = 'APPROVAL_INVALIDATED' where id = '${s.requestId}'`);
    await new Promise((r) => setTimeout(r, 150));
    const t0 = Date.now();
    const d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    await gov;
    expect(Date.now() - t0).toBeGreaterThan(300); // it really waited behind the exclusive lock
    expect(d.json.error).toBe('APPROVAL_INVALIDATED');
    expect(await k.approvalOf(s.requestId)).toBeUndefined();
    expect((await k.requestOf(s.requestId))!.status).toBe('DENIED');
  });

  it('APPROVE racing an invalidation (decision first): the approval is then invalidated, and the request can no longer execute', async () => {
    const s = await k.submit();
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
    await k.govern(`update approvals set status = 'INVALIDATED', invalidation_reason = 'OWNER_CHANGE' where request_id = '${s.requestId}';
                    update action_requests set status = 'DENIED', previous_status = 'AUTHORIZED', primary_reason_code = 'APPROVAL_INVALIDATED' where id = '${s.requestId}'`);
    const e = await k.execute(s.requestId, s.ref);
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_INVALIDATED' });
    expect(await k.refundRows(s.requestId)).toBe(0);
  });
});

describe('decision audit failure and lock timeout', () => {
  it('with audit INSERT revoked, a decision rolls back: the task stays PENDING, the request AWAITING_APPROVAL, and no success is returned', async () => {
    const s = await k.submit();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let d;
    try {
      d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(d.status).toBe(503);
    expect(d.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(d.json.decision).toBeUndefined();
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    expect((await k.requestOf(s.requestId))!.status).toBe('AWAITING_APPROVAL');
    expect(await k.approvalOf(s.requestId)).toBeUndefined();
    // After audit storage recovers the same decision works: nothing was left half-done.
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
  });

  it('an audit failure while refusing a decision also changes nothing and claims nothing', async () => {
    const s = await k.submit();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let d;
    try {
      d = await k.decide(s.taskId, 'demo-requester', { decision: 'APPROVE', request_digest: s.digest });
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(d.status).toBe(503);
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
  });

  it('C-07 (decision side): a request row held by another transaction makes the decision time out with nothing changed', async () => {
    const s = await k.submit();
    const hold = await k.holdRequestRow(s.requestId);
    const t0 = Date.now();
    let d;
    try {
      d = await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    } finally {
      await hold.release();
    }
    expect(Date.now() - t0).toBeLessThan(4500); // bounded: the 2 s lock timeout, not an indefinite wait
    expect(d.status).toBe(503);
    expect(d.json.error).toBe('busy');
    expect((await k.taskOf(s.requestId))!.status).toBe('PENDING');
    expect((await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest })).status).toBe(200);
  });
});

describe('GET /api/v1/approval-tasks (the queue)', () => {
  it('shows an eligible owner the pending task with only queue fields and redacted parameters, and can decide', async () => {
    const s = await k.submit({ params: { unknown_param: 'HIDDEN-VALUE-77' } });
    const { cookie } = await k.login('demo-business-owner');
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    const t = (JSON.parse(res.body).tasks as any[]).find((x) => x.taskId === s.taskId);
    expect(t).toBeDefined();
    expect(Object.keys(t).sort()).toEqual(['action', 'agent', 'canDecide', 'expiresAt', 'parameters', 'policyVersion', 'reason', 'requestDigest', 'requestId', 'requestedAt', 'requester', 'requiredRole', 'resource', 'riskTier', 'taskId']);
    expect(t).toMatchObject({ canDecide: true, reason: null, requestDigest: s.digest, requiredRole: 'Business Owner', riskTier: 'HIGH', resource: 'refund_request_tool', requester: 'Demo Support Requester (synthetic)' });
    expect(t.parameters).toContainEqual({ field: 'amount_minor', value: '1250', classification: 'INTERNAL' });
    expect(t.parameters).toContainEqual({ field: 'unknown_param', value: null, classification: 'NOT_DISPLAYABLE' });
    expect(res.body).not.toContain('HIDDEN-VALUE-77');
    expect(expectNoProtectedData(res.body)).toEqual([]);
  });

  it('shows the Requester their own task without controls, and everyone else nothing', async () => {
    const s = await k.submit();
    const get = async (who: string) => JSON.parse((await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks', headers: { cookie: (await k.login(who)).cookie } })).body).tasks as any[];
    const mine = (await get('demo-requester')).find((x) => x.taskId === s.taskId);
    expect(mine).toMatchObject({ canDecide: false, reason: 'REQUESTER_CANNOT_APPROVE' });
    for (const who of ['demo-data-owner', 'demo-admin', 'demo-auditor', 'demo-reviewer']) {
      expect((await get(who)).find((x) => x.taskId === s.taskId), who).toBeUndefined();
    }
  });

  it('omits decided and expired tasks, requires a session, and is bounded', async () => {
    const decided = await k.submit();
    await k.decide(decided.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: decided.digest });
    const stale = await k.submit();
    await k.govern(`update approval_tasks set expires_at = now() - interval '1 minute' where id = '${stale.taskId}'`);
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks', headers: { cookie: (await k.login('demo-business-owner')).cookie } });
    const tasks = JSON.parse(res.body).tasks as any[];
    expect(tasks.find((x) => x.taskId === decided.taskId)).toBeUndefined();
    expect(tasks.find((x) => x.taskId === stale.taskId)).toBeUndefined();
    expect(tasks.length).toBeLessThanOrEqual(50);
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks' })).statusCode).toBe(401);
  });

  it('seeing a task is not permission to decide it: T_decide authorizes again, after the viewer loses the role', async () => {
    const s = await k.submit();
    const { cookie, csrf } = await k.login('demo-business-owner');
    expect(JSON.parse((await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks', headers: { cookie } })).body).tasks.some((x: any) => x.taskId === s.taskId)).toBe(true);
    await k.govern(`update accounts set roles = '{}' where username = 'demo-business-owner'`);
    try {
      const res = await h.app.inject({
        method: 'POST', url: `/api/v1/approval-tasks/${s.taskId}/decision`, headers: { origin: 'http://localhost:4000', 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
        payload: JSON.stringify({ decision: 'APPROVE', request_digest: s.digest }),
      });
      expect(JSON.parse(res.body).error).toBe('APPROVER_NOT_ELIGIBLE');
      expect(JSON.parse((await h.app.inject({ method: 'GET', url: '/api/v1/approval-tasks', headers: { cookie } })).body).tasks.some((x: any) => x.taskId === s.taskId)).toBe(false);
    } finally {
      await k.govern(`update accounts set roles = '{"Business Owner"}' where username = 'demo-business-owner'`);
    }
  });
});

void IDS;
