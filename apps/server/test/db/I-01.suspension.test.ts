import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';

// I-01, agent and Action Category legs (task 14.1). The USE-CASE leg completes in task 14.3, through config/apply (design 4.5.1);
// I-01 is therefore NOT complete until both legs pass. Every suspension here goes through the real HTTP endpoint with a cookie
// session and CSRF token. `k.govern` is used ONLY to set up a state no endpoint can create yet (BLOCKED_PENDING_REVIEW).
let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
afterAll(async () => h.close());
beforeEach(async () => {
  // Leave every test with an ACTIVE agent and no open suspension, whatever happened inside it.
  const open = await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null');
  for (const s of open) await k.gov('demo-admin', `suspensions/${s.suspension_id}/resume`, { reason: 'test cleanup' });
});

const agentSuspend = (who = 'demo-admin', reason = 'Unusual refund volume') => k.gov(who, 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason });
const categorySuspend = (who = 'demo-admin', reason = 'Pause all financial actions') => k.gov(who, 'suspensions', { target_type: 'ACTION_CATEGORY', use_case_id: GOV.useCase, operation: 'FINANCIAL', reason });

/** One request in each open state, plus one that already executed. */
async function openStates() {
  const awaiting = await k.submit();
  const authorized = await k.authorized();
  const blocked = await k.submit();
  await k.govern(`update action_requests set status = 'BLOCKED_PENDING_REVIEW', previous_status = 'AWAITING_APPROVAL' where id = '${blocked.requestId}'`); // setup only
  const executed = await k.authorized();
  expect((await k.execute(executed.requestId, executed.ref)).json.status).toBe('EXECUTED');
  return { awaiting, authorized, blocked, executed };
}
type Open = Awaited<ReturnType<typeof openStates>>;
async function expectClosed(r: { requestId: string }, code: string) {
  expect(await k.requestOf(r.requestId), r.requestId).toMatchObject({ status: 'DENIED', primary_reason_code: code });
  const t = await k.taskOf(r.requestId);
  const a = await k.approvalOf(r.requestId);
  // R27.13: every PENDING task and every unconsumed APPROVED approval. A task that was already APPROVED stays APPROVED; its approval is what closes.
  if (a) {
    expect(t!.status).toBe('APPROVED');
    expect(a).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'SUSPENSION' });
  } else expect(t!.status).toBe('INVALIDATED');
}
async function expectExecutedUntouched(e: Open['executed'], refundRowsBefore: number) {
  expect((await k.requestOf(e.requestId))!.status).toBe('EXECUTED');
  expect((await k.approvalOf(e.requestId))!.status).toBe('CONSUMED');
  expect(await k.refundRows(e.requestId)).toBe(1);
  expect(await k.refundRows()).toBe(refundRowsBefore);
}

describe('I-01 agent leg: suspend, close every open request, resume restores nothing', () => {
  it('invalidates the task and approval of every open request and denies it with AGENT_NOT_ACTIVE, in one transaction with its audit events (R27.13, R27.17)', async () => {
    const s = await openStates();
    const rows = await k.refundRows();
    const r = await agentSuspend();
    expect(r.status).toBe(200);
    expect(r.json.denied_requests).toBeGreaterThanOrEqual(3);
    for (const x of [s.awaiting, s.authorized, s.blocked]) await expectClosed(x, 'AGENT_NOT_ACTIVE');
    await expectExecutedUntouched(s.executed, rows); // R27.16
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('SUSPENDED');
    // The suspension and every dependent change share one transaction: their audit events carry one transaction timestamp.
    const ev = await h.owner<{ action: string; actor_id: string; ts: Date; payload_summary: any; request_id: string | null }>(
      `select action, actor_id, ts, payload_summary, request_id from audit_events where action in ('AGENT_SUSPENDED','ACTION_REQUEST_DENIED_BY_GOVERNANCE','APPROVAL_TASK_INVALIDATED','APPROVAL_INVALIDATED') and ts >= now() - interval '1 minute' order by seq`,
    );
    const suspended = [...ev].reverse().find((e) => e.action === 'AGENT_SUSPENDED')!; // the latest: other test files share this database
    expect(suspended.actor_id).toBe(GOV.acct.admin);
    expect(suspended.payload_summary).toMatchObject({ reason: 'Unusual refund volume', previous_status: 'ACTIVE', new_status: 'SUSPENDED' });
    for (const x of [s.awaiting, s.authorized, s.blocked]) {
      expect(ev.filter((e) => e.request_id === x.requestId && e.action === 'ACTION_REQUEST_DENIED_BY_GOVERNANCE')).toHaveLength(1);
      // A PENDING task is invalidated; an already APPROVED task is not (its approval is).
      expect(ev.filter((e) => e.request_id === x.requestId && e.action === 'APPROVAL_TASK_INVALIDATED')).toHaveLength(x === s.authorized ? 0 : 1);
    }
    expect(ev.filter((e) => e.request_id === s.authorized.requestId && e.action === 'APPROVAL_INVALIDATED')).toHaveLength(1);
    expect(new Set(ev.filter((e) => e.request_id && [s.awaiting, s.authorized, s.blocked].some((x) => x.requestId === e.request_id)).map((e) => e.ts.getTime())).size).toBe(1);
  });

  it('while suspended every new request from the agent is denied AGENT_NOT_ACTIVE (R27.5)', async () => {
    expect((await agentSuspend()).status).toBe(200);
    const r = await h.post(k.refundBody(), { ref: await h.ref() });
    expect(r.json).toMatchObject({ decision: 'DENY', primary_reason_code: 'AGENT_NOT_ACTIVE' });
  });

  it('resume returns only a SUSPENDED agent to ACTIVE and restores no approval, task or request; a new request and new approval are needed (R27.12, R27.15, R27.20)', async () => {
    const s = await openStates();
    const sus = await agentSuspend();
    const open = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!;
    const res = await k.gov('demo-admin', `suspensions/${open.suspension_id}/resume`, { reason: 'Reviewed and cleared' });
    expect(res.status).toBe(200);
    expect(sus.status).toBe(200);
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
    for (const x of [s.awaiting, s.authorized, s.blocked]) await expectClosed(x, 'AGENT_NOT_ACTIVE'); // nothing came back
    // The previously authorized request cannot run, and approving again is impossible: the task is INVALIDATED.
    expect((await k.execute(s.authorized.requestId, s.authorized.ref)).json).toMatchObject({ status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE' }); // the recorded terminal result (R31.2)
    expect((await k.decide(s.awaiting.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.awaiting.digest })).json.error).toBe('APPROVAL_INVALIDATED');
    expect(await k.refundRows(s.authorized.requestId)).toBe(0);
    // A new request needs its own approval.
    const fresh = await k.submit();
    expect(fresh.body).toMatchObject({ decision: 'REQUIRE_APPROVAL', status: 'AWAITING_APPROVAL' });
    const again = await k.gov('demo-admin', `suspensions/${open.suspension_id}/resume`, { reason: 'twice' });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe('NOT_SUSPENDED');
  });

  it('records the reason, acting user, target and timestamp, and refuses a missing reason (R27.4)', async () => {
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent })).status).toBe(400);
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'AGENT', agent_id: IDS.agent, reason: '   ' })).status).toBe(400);
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
    expect((await agentSuspend()).status).toBe(200);
    const s = (await h.owner<{ reason: string; suspended_by: string; suspended_at: Date; target_type: string; agent_id: string }>('select * from suspensions where resumed_at is null'))[0]!;
    expect(s).toMatchObject({ reason: 'Unusual refund volume', suspended_by: GOV.acct.admin, target_type: 'AGENT', agent_id: IDS.agent });
    expect(Math.abs(Date.now() - s.suspended_at.getTime())).toBeLessThan(120_000);
    expect((await agentSuspend()).json.error).toBe('ALREADY_SUSPENDED');
  });
});

describe('I-01 category leg', () => {
  it('suspends one Action Category for the use case: its open requests are denied ACTION_CATEGORY_SUSPENDED, other categories keep working, and resume restores nothing (R27.14, R27.6)', async () => {
    const s = await openStates();
    const rows = await k.refundRows();
    const r = await categorySuspend();
    expect(r.status).toBe(200);
    for (const x of [s.awaiting, s.authorized, s.blocked]) await expectClosed(x, 'ACTION_CATEGORY_SUSPENDED');
    await expectExecutedUntouched(s.executed, rows);
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE'); // the agent itself is untouched
    // A READ from the same agent is a different category and still works; a refund (FINANCIAL) is denied.
    const read = await h.post(h.body(), { ref: await h.ref() });
    expect(read.json).toMatchObject({ decision: 'ALLOW', status: 'EXECUTED' });
    const refund = await h.post(k.refundBody(), { ref: await h.ref() });
    expect(refund.json).toMatchObject({ decision: 'DENY', primary_reason_code: 'ACTION_CATEGORY_SUSPENDED' });
    const open = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!;
    expect((await k.gov('demo-admin', `suspensions/${open.suspension_id}/resume`, { reason: 'Cleared' })).status).toBe(200);
    for (const x of [s.awaiting, s.authorized, s.blocked]) await expectClosed(x, 'ACTION_CATEGORY_SUSPENDED');
    expect((await k.submit()).body.decision).toBe('REQUIRE_APPROVAL'); // new requests work again, and need their own approval
  });
  it('rejects a second suspension of the same category and an unknown use case or operation', async () => {
    expect((await categorySuspend()).status).toBe(200);
    expect((await categorySuspend()).json.error).toBe('ALREADY_SUSPENDED');
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'ACTION_CATEGORY', use_case_id: '00000000-0000-4000-8000-0000000000ff', operation: 'FINANCIAL', reason: 'x' })).status).toBe(404);
    expect((await k.gov('demo-admin', 'suspensions', { target_type: 'ACTION_CATEGORY', use_case_id: GOV.useCase, operation: 'LAUNCH', reason: 'x' })).status).toBe(400);
  });
});

describe('who may suspend and resume (R27.3, R27.10, R1.6)', () => {
  it('an Administrator and the assigned Security Owner may; anyone else is refused and the refusal is recorded', async () => {
    for (const who of ['demo-business-owner', 'demo-data-owner', 'demo-requester', 'demo-reviewer', 'demo-auditor']) {
      const before = Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'SUSPENSION_REJECTED'`))[0]!.n);
      const r = await agentSuspend(who);
      expect(r.status, who).toBe(403);
      expect(r.json.error).toBe('GOVERNANCE_NOT_AUTHORIZED');
      expect(Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'SUSPENSION_REJECTED'`))[0]!.n), who).toBe(before + 1);
    }
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
    expect((await agentSuspend('demo-security-owner', 'Security review')).status).toBe(200);
    const open = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!;
    expect((await k.gov('demo-business-owner', `suspensions/${open.suspension_id}/resume`, { reason: 'no' })).status).toBe(403);
    expect((await k.gov('demo-security-owner', `suspensions/${open.suspension_id}/resume`, { reason: 'ok' })).status).toBe(200);
  });

  it('a Security Owner of ANOTHER use case is refused: holding the role is not enough, the assignment is checked after L1 (R27.10)', async () => {
    // Setup: the use case's Security Owner becomes a different account, so demo-security-owner keeps the role label but is not assigned.
    await k.govern(`update accounts set roles = roles || '{"Security Owner"}' where username = 'demo-data-owner'; update use_case_owners set account_id = '${GOV.acct.data}' where use_case_id = '${GOV.useCase}' and role = 'SECURITY_OWNER'`);
    try {
      const r = await agentSuspend('demo-security-owner');
      expect(r.status).toBe(403);
      expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
      expect(Number((await h.owner<{ n: string }>(`select count(*) n from audit_events where action = 'SUSPENSION_REJECTED' and payload_summary->>'rejection' = 'GOVERNANCE_NOT_AUTHORIZED' and actor_id = '${GOV.acct.security}'`))[0]!.n)).toBeGreaterThan(0);
      expect((await agentSuspend('demo-data-owner')).status).toBe(200); // the newly assigned one may
    } finally {
      await k.govern(`update use_case_owners set account_id = '${GOV.acct.security}' where use_case_id = '${GOV.useCase}' and role = 'SECURITY_OWNER'; update accounts set roles = '{"Data Owner"}' where username = 'demo-data-owner'`);
    }
  });

  it('keeps the browser rules: no CSRF token, no Origin, no session, and an agent credential are all refused before any state changes', async () => {
    const body = { target_type: 'AGENT', agent_id: IDS.agent, reason: 'x' };
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/suspensions', body, { csrf: false })).status).toBe(403);
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/suspensions', body, { origin: null })).status).toBe(403);
    const anon = await h.app.inject({ method: 'POST', url: '/api/v1/governance/suspensions', headers: { origin: 'http://localhost:4000', 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    expect(anon.statusCode).toBe(401);
    const agent = await h.app.inject({ method: 'POST', url: '/api/v1/governance/suspensions', headers: { origin: 'http://localhost:4000', 'content-type': 'application/json', authorization: `Bearer ${h.secrets.integrationKey}` }, payload: JSON.stringify(body) });
    expect(agent.statusCode).toBe(401);
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
  });
});

describe('Suspension Requests have no enforcement effect (R27.9, R27.11)', () => {
  const asReq = (who: string) => k.gov(who, 'suspension-requests', { target_type: 'AGENT', agent_id: IDS.agent, reason: 'Possible misuse' });
  it('Business, Data and Legal Owners may submit; nothing is enforced until an authorized person applies it', async () => {
    const open = await k.submit();
    for (const who of ['demo-business-owner', 'demo-data-owner']) expect((await asReq(who)).status, who).toBe(201);
    for (const who of ['demo-requester', 'demo-reviewer', 'demo-auditor', 'demo-admin']) expect((await asReq(who)).status, who).toBe(403);
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
    expect((await k.requestOf(open.requestId))!.status).toBe('AWAITING_APPROVAL');
    expect((await h.owner<{ n: string }>('select count(*) n from suspensions where resumed_at is null'))[0]!.n).toBe('0');
    const ev = await h.owner<{ actor_id: string; payload_summary: any }>(`select actor_id, payload_summary from audit_events where action = 'SUSPENSION_REQUEST_SUBMITTED' order by seq desc limit 2`);
    expect(ev).toHaveLength(2);
    expect(ev[0]!.payload_summary.reason).toBe('Possible misuse');
    await h.owner(`update suspension_requests set status = 'WITHDRAWN' where status = 'OPEN'`).catch(() => {});
  });

  it('the submitter can withdraw; another person cannot (and cannot tell it exists)', async () => {
    const r = await asReq('demo-business-owner');
    const id = r.json.suspension_request_id as string;
    expect((await k.gov('demo-data-owner', `suspension-requests/${id}/withdraw`, {})).status).toBe(404);
    expect((await k.gov('demo-business-owner', `suspension-requests/${id}/withdraw`, {})).status).toBe(200);
    expect((await k.gov('demo-business-owner', `suspension-requests/${id}/withdraw`, {})).json.error).toBe('NOT_OPEN');
  });

  it('the Security Owner (or an Administrator) applies it as a real suspension, or declines it; others cannot decide', async () => {
    const applyMe = (await asReq('demo-business-owner')).json.suspension_request_id as string;
    expect((await k.gov('demo-business-owner', `suspension-requests/${applyMe}/decision`, { decision: 'APPLY', reason: 'x' })).status).toBe(403);
    const open = await k.submit();
    const applied = await k.gov('demo-security-owner', `suspension-requests/${applyMe}/decision`, { decision: 'APPLY', reason: 'Confirmed' });
    expect(applied.status).toBe(200);
    expect(applied.json).toMatchObject({ status: 'APPLIED' });
    await expectClosed(open, 'AGENT_NOT_ACTIVE');
    expect((await h.owner<{ status: string; applied_suspension_id: string }>('select status, applied_suspension_id from suspension_requests where id = $1', [applyMe]))[0]).toMatchObject({ status: 'APPLIED' });
    const o = (await h.owner<{ suspension_id: string }>('select suspension_id from suspensions where resumed_at is null'))[0]!;
    await k.gov('demo-admin', `suspensions/${o.suspension_id}/resume`, { reason: 'done' });
    const declineMe = (await asReq('demo-data-owner')).json.suspension_request_id as string;
    expect((await k.gov('demo-admin', `suspension-requests/${declineMe}/decision`, { decision: 'DECLINE', reason: 'Not warranted' })).json.status).toBe('DECLINED');
    expect((await h.owner<{ status: string }>('select status from agents where id = $1', [IDS.agent]))[0]!.status).toBe('ACTIVE');
    const actions = (await h.owner<{ action: string }>(`select action from audit_events where action like 'SUSPENSION_REQUEST_%' order by seq`)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['SUSPENSION_REQUEST_SUBMITTED', 'SUSPENSION_REQUEST_APPLIED', 'SUSPENSION_REQUEST_DECLINED', 'SUSPENSION_REQUEST_WITHDRAWN']));
  });
});
