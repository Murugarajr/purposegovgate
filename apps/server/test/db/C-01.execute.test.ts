import { uuidv7 } from '@pgg/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createFaultDb } from './faults';
import { IDS, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
import { TEST_DB_NAME, assertTestDatabaseName } from './test-target';

let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
afterAll(async () => h.close());

const actions = async (requestId: string) => (await h.owner<{ action: string }>('select action from audit_events where request_id = $1 order by audit_events.seq', [requestId])).map((x) => x.action);
const decisionsOf = (requestId: string) => h.owner<{ kind: string; decision: string; primary_code: string | null; findings: { code: string }[] }>(`select kind, decision, primary_code, findings from decisions where request_id = $1 order by created_at, kind`, [requestId]);

describe('11.1 the commit point: happy path and eligibility', () => {
  it('approve then execute: one refund row, EXECUTED, an ALLOW Re-evaluation Record, the approval CONSUMED, ordered evidence, and a receipt', async () => {
    const a = await k.authorized();
    const e = await k.execute(a.requestId, a.ref);
    expect(e.status).toBe(200);
    expect(e.headers['cache-control']).toContain('no-store');
    expect(e.json).toMatchObject({ decision: 'ALLOW', status: 'EXECUTED', replay: false });
    expect(e.json.receipt).toMatchObject({ request_id: a.requestId, operation_type: 'REFUND_REQUEST', completion_status: 'COMPLETED', target_ref: 'TCK-1042' });
    expect(Object.keys(e.json.receipt).sort()).toEqual(['completed_at', 'completion_status', 'operation_type', 'outcome_reference', 'request_id', 'target_ref']);
    expect(e.text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '')).not.toMatch(/1250|GBP/); // no amount or currency on the receipt

    const row = await k.one<{ amount_minor: string; currency: string; target_id: string }>('select amount_minor::text, currency, target_id from refund_requests_demo where request_id = $1', [a.requestId]);
    expect(row).toEqual({ amount_minor: '1250', currency: 'GBP', target_id: 'TCK-1042' });
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: 'EXECUTED', previous_status: 'AUTHORIZED' });
    const ds = await decisionsOf(a.requestId);
    expect(ds.map((d) => `${d.kind}:${d.decision}`)).toEqual(['INITIAL:REQUIRE_APPROVAL', 'REEVAL_COMMIT:ALLOW']);
    expect(await actions(a.requestId)).toEqual([
      'ACTION_REQUESTED', 'POLICY_EVALUATED', 'APPROVAL_TASK_CREATED', 'APPROVAL_DECIDED', 'EXECUTION_INTENT', 'TOOL_CALL', 'EXECUTION_COMMITTED',
    ]);
    expect(await k.count(`select count(*) n from execution_attempts where request_id = $1 and outcome = 'COMMITTED'`, [a.requestId])).toBe(1);
    const receiptRow = await k.one<{ outcome_reference: string }>('select outcome_reference from operation_receipts where request_id = $1', [a.requestId]);
    const committed = await k.one<{ event_id: string }>(`select event_id from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [a.requestId]);
    expect(receiptRow!.outcome_reference).toBe(committed!.event_id);
  });

  it('execute before approval: HUMAN_APPROVAL_REQUIRED, no effect, still AWAITING_APPROVAL', async () => {
    const s = await k.submit();
    const e = await k.execute(s.requestId, s.ref);
    expect(e.json).toMatchObject({ status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED' });
    expect(await k.refundRows(s.requestId)).toBe(0);
    expect((await k.requestOf(s.requestId))!.status).toBe('AWAITING_APPROVAL');
  });

  it('execute after a REJECT or on a DENIED request returns the recorded status and applies nothing', async () => {
    const s = await k.submit();
    await k.decide(s.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: s.digest });
    const e = await k.execute(s.requestId, s.ref);
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED' });
    expect(await k.refundRows(s.requestId)).toBe(0);
  });

  it('is scoped to the caller: another requester, a missing key, a bad reference and a stranger all see nothing', async () => {
    const a = await k.authorized();
    const other = await h.ref('demo-admin');
    expect((await k.execute(a.requestId, other)).status).toBe(404);
    expect((await k.execute(a.requestId, a.ref, undefined, null)).status).toBe(401);
    expect((await k.execute(a.requestId, 'pgg_rsr_' + 'Q'.repeat(43))).status).toBe(401);
    expect((await k.execute(uuidv7(), a.ref)).status).toBe(404);
    expect((await k.execute('not-a-uuid', a.ref)).status).toBe(404);
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
  });

  it('rejects any business parameter at execution time', async () => {
    const a = await k.authorized();
    for (const payload of [{ amount_minor: '99999' }, { params: { amount_minor: '1' } }, { approval_id: 'not-a-uuid' }]) {
      const res = await h.app.inject({
        method: 'POST', url: `/gw/v1/actions/${a.requestId}/execute`,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': a.ref }, payload: JSON.stringify(payload),
      });
      expect(res.statusCode).toBe(400);
    }
    expect(await k.refundRows(a.requestId)).toBe(0);
    const ok = await k.execute(a.requestId, a.ref);
    expect(ok.json.status).toBe('EXECUTED');
    expect((await k.one<{ amount_minor: string }>('select amount_minor::text from refund_requests_demo where request_id = $1', [a.requestId]))!.amount_minor).toBe('1250');
  });
});

describe('C-01 at most once under concurrency', () => {
  it('20 parallel /execute calls on one AUTHORIZED refund: one row, one CONSUMED approval, the rest ACTION_IN_PROGRESS or ACTION_ALREADY_EXECUTED', async () => {
    const a = await k.authorized();
    const results = await Promise.all(Array.from({ length: 20 }, () => k.execute(a.requestId, a.ref)));
    const first = results.filter((r) => r.status === 200 && r.json.replay === false);
    const inProgress = results.filter((r) => r.status === 409 && r.json.error === 'ACTION_IN_PROGRESS');
    const already = results.filter((r) => r.status === 200 && r.json.primary_reason_code === 'ACTION_ALREADY_EXECUTED');
    expect(first).toHaveLength(1);
    expect(first.length + inProgress.length + already.length).toBe(20);
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect(await k.count(`select count(*) n from approvals where request_id = $1 and status = 'CONSUMED'`, [a.requestId])).toBe(1);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [a.requestId])).toBe(1);
    expect(await k.count(`select count(*) n from execution_attempts where request_id = $1 and outcome = 'COMMITTED'`, [a.requestId])).toBe(1);
  });
});

describe('P-01 an approval is bound to its request', () => {
  it("an approval for request A presented for request B: APPROVAL_REQUEST_MISMATCH (unconsumed) or APPROVAL_ALREADY_USED (consumed), and B is unchanged", async () => {
    const a = await k.authorized();
    const b = await k.authorized();
    const bBefore = await k.requestOf(b.requestId);

    const unconsumed = await k.execute(b.requestId, b.ref, a.approval!.id);
    expect(unconsumed.status).toBe(409);
    expect(unconsumed.json.error).toBe('APPROVAL_REQUEST_MISMATCH');
    expect(await k.requestOf(b.requestId)).toEqual(bBefore);
    expect(await k.refundRows(b.requestId)).toBe(0);
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED'); // A's approval was not touched

    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED'); // now A consumes it
    const consumed = await k.execute(b.requestId, b.ref, a.approval!.id);
    expect(consumed.status).toBe(409);
    expect(consumed.json.error).toBe('APPROVAL_ALREADY_USED');
    expect(await k.requestOf(b.requestId)).toEqual(bBefore);
    expect(await k.refundRows(b.requestId)).toBe(0);
    expect((await k.execute(b.requestId, b.ref)).json.status).toBe('EXECUTED'); // B still runs with its own approval
  });

  it('an unknown approval id is treated as a mismatch, and the correct id is accepted but is never authority by itself', async () => {
    const a = await k.authorized();
    expect((await k.execute(a.requestId, a.ref, uuidv7())).json.error).toBe('APPROVAL_REQUEST_MISMATCH');
    const s = await k.submit(); // no approval yet: a valid-looking id changes nothing
    expect((await k.execute(s.requestId, s.ref, a.approval!.id)).json.error).toBe('APPROVAL_REQUEST_MISMATCH');
    expect((await k.execute(a.requestId, a.ref, a.approval!.id)).json.status).toBe('EXECUTED');
  });
});

describe('11.1 revalidation closes the request (T_close)', () => {
  const cases: { name: string; apply: string; restore: string; code: string; status: 'DENIED' | 'EXPIRED' }[] = [
    { name: 'the agent was suspended', apply: `update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`, restore: `update agents set status = 'ACTIVE' where id = '${IDS.agent}'`, code: 'AGENT_NOT_ACTIVE', status: 'DENIED' },
    { name: 'the use case was suspended', apply: `update use_cases set status = 'SUSPENDED' where id = (select use_case_id from agents where id = '${IDS.agent}')`, restore: `update use_cases set status = 'ACTIVE' where id = (select use_case_id from agents where id = '${IDS.agent}')`, code: 'USE_CASE_NOT_ACTIVE', status: 'DENIED' },
    { name: 'the permission was revoked', apply: `update permissions set status = 'REVOKED' where id = '00000000-0000-4000-8000-000000000203'`, restore: `update permissions set status = 'ACTIVE' where id = '00000000-0000-4000-8000-000000000203'`, code: 'TOOL_ACCESS_NOT_APPROVED', status: 'DENIED' },
    { name: 'the tool version changed', apply: `update tools set version = '2.0' where id = '${IDS.refundTool}'`, restore: `update tools set version = '1.0' where id = '${IDS.refundTool}'`, code: 'RESOURCE_VERSION_CHANGED', status: 'DENIED' },
    { name: 'the approver lost the owner role', apply: `update accounts set roles = '{}' where username = 'demo-business-owner'`, restore: `update accounts set roles = '{"Business Owner"}' where username = 'demo-business-owner'`, code: 'APPROVAL_INVALIDATED', status: 'DENIED' },
  ];
  it.each(cases)('$name: DENIED with $code, the approval INVALIDATED, a DENY Re-evaluation Record, no effect', async (c) => {
    const a = await k.authorized();
    await k.govern(c.apply);
    let e;
    try {
      e = await k.execute(a.requestId, a.ref);
    } finally {
      await k.govern(c.restore);
    }
    expect(e.status).toBe(200);
    expect(e.json).toMatchObject({ decision: 'DENY', status: c.status, primary_reason_code: c.code });
    expect(e.json.receipt).toBeUndefined();
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: c.status, primary_reason_code: c.code });
    expect((await k.approvalOf(a.requestId))).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'REVALIDATION_FAILED' }); // R31.14
    expect(await k.refundRows(a.requestId)).toBe(0);
    const re = (await decisionsOf(a.requestId)).find((d) => d.kind === 'REEVAL_COMMIT')!;
    expect(re).toMatchObject({ decision: 'DENY', primary_code: c.code });
    expect(re.findings.map((f) => f.code)).toContain(c.code);
    expect(await actions(a.requestId)).toContain('REVALIDATION_FAILED');
    expect(await actions(a.requestId)).not.toContain('EXECUTION_COMMITTED');
    expect(await k.count(`select count(*) n from execution_attempts where request_id = $1 and outcome = 'ROLLED_BACK'`, [a.requestId])).toBe(1);
    // closed for good: a later attempt reports the recorded status and does nothing, even though the cause was restored
    const again = await k.execute(a.requestId, a.ref);
    expect(again.json).toMatchObject({ status: c.status, primary_reason_code: c.code });
    expect(await k.refundRows(a.requestId)).toBe(0);
  });

  it('an agent-facing denial for a lifecycle reason stays generic (R11.12)', async () => {
    const a = await k.authorized();
    await k.govern(`update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`);
    let e;
    try {
      e = await k.execute(a.requestId, a.ref);
    } finally {
      await k.govern(`update agents set status = 'ACTIVE' where id = '${IDS.agent}'`);
    }
    expect(e.json.explanation).toBe('This request is not permitted at this time.');
    expect(e.text).not.toMatch(/SUSPENDED/i);
  });

  it('an expired approval: EXPIRED with APPROVAL_EXPIRED, the approval EXPIRED, no effect (R31.10)', async () => {
    const a = await k.authorized();
    await k.govern(`update approvals set expires_at = now() - interval '1 minute' where request_id = '${a.requestId}'`);
    const e = await k.execute(a.requestId, a.ref);
    expect(e.json).toMatchObject({ decision: 'DENY', status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect((await k.approvalOf(a.requestId))!.status).toBe('EXPIRED');
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: 'EXPIRED', primary_reason_code: 'APPROVAL_EXPIRED' });
    expect(await k.refundRows(a.requestId)).toBe(0);
  });

  it('tampered Material Parameters: REQUEST_PARAMETERS_CHANGED, because the digest is recomputed from the stored parameters (R13.3)', async () => {
    const a = await k.authorized();
    await k.govern(`update action_requests set material_params = jsonb_set(material_params, '{params,amount_minor}', '"999999"') where id = '${a.requestId}'`);
    const e = await k.execute(a.requestId, a.ref);
    expect(e.json).toMatchObject({ status: 'DENIED', primary_reason_code: 'REQUEST_PARAMETERS_CHANGED' });
    expect(await k.refundRows(a.requestId)).toBe(0);
  });

  it('if T_close cannot be written the request stays AUTHORIZED and the next attempt runs a complete commit point (R31.12)', async () => {
    const a = await k.authorized();
    await k.govern(`update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`);
    await h.owner('REVOKE INSERT ON execution_attempts FROM pgg_app'); // T_close records the ROLLED_BACK attempt, so this makes it fail
    let first;
    try {
      first = await k.execute(a.requestId, a.ref);
    } finally {
      await h.owner('GRANT INSERT ON execution_attempts TO pgg_app');
      await k.govern(`update agents set status = 'ACTIVE' where id = '${IDS.agent}'`);
    }
    expect(first.status).toBe(503);
    expect(first.json.error).toBe('close_not_recorded');
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED'); // T_close rolled back as a whole
    expect(await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_COMMIT'`, [a.requestId])).toBe(0);
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED'); // a complete commit point on the later attempt
    expect(await k.refundRows(a.requestId)).toBe(1);
  });
});

describe('R-01 a deterministic failure closes as FAILED', () => {
  it.each([['amount_minor', '0'], ['amount_minor', 'not-a-number']])('%s=%s is rejected by the fixture: FAILED, approval INVALIDATED and not consumed, no effect', async (key, value) => {
    const a = await k.authorized({ params: { [key]: value } });
    const e = await k.execute(a.requestId, a.ref);
    expect(e.status).toBe(200);
    expect(e.json).toMatchObject({ status: 'FAILED' });
    expect(e.json.receipt).toBeUndefined();
    expect(await k.requestOf(a.requestId)).toMatchObject({ status: 'FAILED' });
    expect(await k.approvalOf(a.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'DETERMINISTIC_FAILURE' });
    expect(await k.refundRows(a.requestId)).toBe(0);
    const acts = await actions(a.requestId);
    expect(acts).toContain('EXECUTION_FAILED');
    expect(acts).not.toContain('EXECUTION_COMMITTED');
    expect(acts).not.toContain('EXECUTION_INTENT'); // the intent record rolled back with everything else
    expect(await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_COMMIT'`, [a.requestId])).toBe(0);
    expect(await k.count(`select count(*) n from operation_receipts where request_id = $1`, [a.requestId])).toBe(0);
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('FAILED'); // terminal
  });
});

describe('audit failure rolls the commit point back (R16.5)', () => {
  it('with audit INSERT revoked: no refund row, the approval not consumed, still AUTHORIZED, no success and no receipt', async () => {
    const a = await k.authorized();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let e;
    try {
      e = await k.execute(a.requestId, a.ref);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(e.status).toBe(503);
    expect(e.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(e.json.receipt).toBeUndefined();
    expect(e.json.status).toBeUndefined();
    expect(e.text).not.toContain('TCK-1042');
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED');
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect(await k.count('select count(*) n from decisions where request_id = $1 and kind = $2', [a.requestId, 'REEVAL_COMMIT'])).toBe(0);
    expect(await k.count('select count(*) n from execution_attempts where request_id = $1', [a.requestId])).toBe(0);
    // Once audit storage recovers, the explicit retry runs a complete commit point and succeeds exactly once.
    const retry = await k.execute(a.requestId, a.ref);
    expect(retry.json.status).toBe('EXECUTED');
    expect(await k.refundRows(a.requestId)).toBe(1);
  });
});

describe('R-02 an injected abort leaves the request AUTHORIZED', () => {
  it('a serialization failure at the fixture write: nothing committed, an explicit retry succeeds once', async () => {
    const f = await startHarness({}, {}, { makeDb: (url) => createFaultDb(url, { kind: 'failStatement', when: /insert into refund_requests_demo/i, code: '40001' }, { max: 10 }) });
    const kit = refundKit(f);
    try {
      const a = await kit.authorized();
      const e1 = await kit.execute(a.requestId, a.ref);
      expect(e1.status).toBe(503);
      expect(e1.json.error).toBe('transient_failure');
      expect(await kit.refundRows(a.requestId)).toBe(0);
      expect((await kit.approvalOf(a.requestId))!.status).toBe('APPROVED');
      expect((await kit.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
      expect(await kit.count(`select count(*) n from audit_events where request_id = $1 and action in ('EXECUTION_INTENT','TOOL_CALL','EXECUTION_COMMITTED')`, [a.requestId])).toBe(0);
      const e2 = await kit.execute(a.requestId, a.ref);
      expect(e2.json.status).toBe('EXECUTED');
      expect(await kit.refundRows(a.requestId)).toBe(1);
    } finally {
      await f.close();
    }
  });
});

describe('C-06 and C-07 real PostgreSQL contention', () => {
  it('C-06: a real deadlock between the commit point and another transaction aborts one of them; the server maps it to a transient rollback and the next attempt succeeds', async () => {
    const a = await k.authorized();
    assertTestDatabaseName(TEST_DB_NAME);
    const raw = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await raw.connect();
    await raw.query('SET search_path TO pgg');
    await raw.query('BEGIN');
    // The other transaction holds the approval row first...
    await raw.query(`UPDATE approvals SET has_comment = has_comment WHERE request_id = $1`, [a.requestId]);
    const exec = k.execute(a.requestId, a.ref); // ...the commit point locks the request row, then waits for the approval row...
    expect(await k.waitForLockWait(/approvals/i)).toBe(true);
    // ...and now the other transaction asks for the request row: a genuine lock cycle.
    const rawWait = raw.query(`SELECT 1 FROM action_requests WHERE id = $1 FOR UPDATE`, [a.requestId]).then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
    const result = await exec;
    // The commit point waited first, so PostgreSQL's deadlock check runs in it and aborts it.
    expect(result.status).toBe(503);
    expect(result.json.error).toBe('transient_failure');
    expect(await rawWait).toBe('ok');
    await raw.query('ROLLBACK');
    await raw.end();
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED');
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
    expect(await k.refundRows(a.requestId)).toBe(1);
  });

  it('C-06 (raw): two raw transactions locking two rows in opposite order get a 40P01 from PostgreSQL', async () => {
    const a = await k.authorized();
    const b = await k.authorized();
    const open = async () => {
      const c = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
      await c.connect();
      await c.query('SET search_path TO pgg');
      await c.query('BEGIN');
      return c;
    };
    const c1 = await open();
    const c2 = await open();
    try {
      await c1.query('SELECT 1 FROM action_requests WHERE id = $1 FOR UPDATE', [a.requestId]);
      await c2.query('SELECT 1 FROM action_requests WHERE id = $1 FOR UPDATE', [b.requestId]);
      const p1 = c1.query('SELECT 1 FROM action_requests WHERE id = $1 FOR UPDATE', [b.requestId]).then(() => 'ok', (e: { code?: string }) => e.code);
      await new Promise((r) => setTimeout(r, 150));
      const p2 = c2.query('SELECT 1 FROM action_requests WHERE id = $1 FOR UPDATE', [a.requestId]).then(() => 'ok', (e: { code?: string }) => e.code);
      // PostgreSQL aborts exactly one of the two with 40P01 and the other then gets its lock. Which reply the client processes first is not
      // ordered across two connections, so both outcomes are collected and compared as a set, not by arrival.
      const outcomes = await Promise.all([p1, p2]);
      expect([...outcomes].sort()).toEqual(['40P01', 'ok']);
    } finally {
      await c1.query('ROLLBACK').catch(() => {});
      await c2.query('ROLLBACK').catch(() => {});
      await c1.end();
      await c2.end();
    }
  });

  it('C-07: exclusive governance lock held longer than 2 s: execute returns a bounded busy response, nothing changed, and works afterwards', async () => {
    const a = await k.authorized();
    assertTestDatabaseName(TEST_DB_NAME);
    const raw = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await raw.connect();
    await raw.query('BEGIN');
    await raw.query('SELECT pg_advisory_xact_lock(5201)');
    const t0 = Date.now();
    let e;
    try {
      e = await k.execute(a.requestId, a.ref);
    } finally {
      await raw.query('ROLLBACK');
      await raw.end();
    }
    const waited = Date.now() - t0;
    expect(waited).toBeGreaterThan(1800);
    expect(waited).toBeLessThan(4500);
    expect(e.status).toBe(503);
    expect(e.json.error).toBe('governance_change_in_progress');
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect((await k.requestOf(a.requestId))!.status).toBe('AUTHORIZED');
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
  });

  it('C-07: a request row held by another transaction: execute answers ACTION_IN_PROGRESS at once and applies nothing', async () => {
    const a = await k.authorized();
    const hold = await k.holdRequestRow(a.requestId);
    const t0 = Date.now();
    let e;
    try {
      e = await k.execute(a.requestId, a.ref);
    } finally {
      await hold.release();
    }
    expect(Date.now() - t0).toBeLessThan(1500); // NOWAIT, not the 2 s lock timeout
    expect(e.status).toBe(409);
    expect(e.json.error).toBe('ACTION_IN_PROGRESS');
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect((await k.execute(a.requestId, a.ref)).json.status).toBe('EXECUTED');
  });
});
