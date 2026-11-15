import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashKey, IDS, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
const P03_INTEGRATION = '00000000-0000-4000-8000-0000000000e8';
afterAll(async () => {
  // The demo console binds to exactly one ACTIVE integration that holds a credential, so P-03's extra one must not stay ACTIVE.
  await k.govern(`update integrations set status = 'RETIRED' where id = '${P03_INTEGRATION}'`);
  await h.close();
});

/** An approved and executed refund, and the exact receipt returned by the commit. */
async function executedRefund() {
  const a = await k.authorized();
  const first = await k.execute(a.requestId, a.ref);
  expect(first.json.status).toBe('EXECUTED');
  return { ...a, first, receipt: first.json.receipt as Record<string, unknown> };
}
const evidenceCount = (requestId: string) =>
  k.count(`select count(*) n from audit_events where request_id = $1 and action in ('EXECUTION_INTENT','TOOL_CALL','EXECUTION_COMMITTED')`, [requestId]);
const retryBody = (a: { key: string }) => k.refundBody({ idempotency_key: a.key });

describe('H-03 receipt replay: identical receipt, no second effect', () => {
  it('two matching resubmissions and an /execute retry return the byte-equal receipt, with one row, no new Execution Evidence and no-store', async () => {
    const a = await executedRefund();
    const expected = JSON.stringify(a.receipt);
    const evidenceBefore = await evidenceCount(a.requestId);
    const reevalBefore = await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_RELEASE'`, [a.requestId]);

    const r1 = await h.post(retryBody(a), { ref: a.ref });
    const r2 = await h.post(retryBody(a), { ref: await h.ref() }); // a refreshed session too (P-04)
    const e3 = await k.execute(a.requestId, a.ref);
    for (const r of [r1, r2, e3]) {
      expect(r.status).toBe(200);
      expect(r.headers['cache-control']).toContain('no-store');
      expect(r.json).toMatchObject({ request_id: a.requestId, decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED', replay: true });
      expect(JSON.stringify(r.json.receipt)).toBe(expected);
    }
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect(await evidenceCount(a.requestId)).toBe(evidenceBefore); // no new Execution Evidence and no second effect
    // But each retry IS authorized afresh and recorded: a Re-evaluation Record and an Audit Event per retry (R11.15, R14.5).
    expect(await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_RELEASE' and decision = 'ALLOW'`, [a.requestId])).toBe(reevalBefore + 3);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'RECEIPT_RETURNED'`, [a.requestId])).toBe(3);
    expect(await k.count(`select count(*) n from execution_attempts where request_id = $1 and outcome = 'COMMITTED'`, [a.requestId])).toBe(1);
    expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
  });

  it('the receipt holds only the permitted fields: no amount, currency, parameters, customer data or model output', async () => {
    const a = await executedRefund();
    const r = await h.post(retryBody(a), { ref: a.ref });
    expect(Object.keys(r.json.receipt).sort()).toEqual(['completed_at', 'completion_status', 'operation_type', 'outcome_reference', 'request_id', 'target_ref']);
    expect(JSON.stringify(r.json.receipt)).not.toMatch(/1250|GBP|amount|currency|params|email/i);
    expect(r.json.receipt.target_ref).toBe('TCK-1042');
  });
});

describe('H-04 receipt after revocation: status metadata only', () => {
  it.each([
    ['the agent Permission was revoked', `update permissions set status = 'REVOKED' where id = '00000000-0000-4000-8000-000000000203'`, `update permissions set status = 'ACTIVE' where id = '00000000-0000-4000-8000-000000000203'`],
    ['the agent was suspended', `update agents set status = 'SUSPENDED' where id = '${IDS.agent}'`, `update agents set status = 'ACTIVE' where id = '${IDS.agent}'`],
  ])('%s after the commit: ACTION_ALREADY_EXECUTED with no receipt, no target and no parameters, and no new effect', async (_name, apply, restore) => {
    const a = await executedRefund();
    const rowsBefore = await k.refundRows();
    const evidenceBefore = await evidenceCount(a.requestId);
    await k.govern(apply);
    let viaIntake, viaExecute;
    try {
      viaIntake = await h.post(retryBody(a), { ref: a.ref });
      viaExecute = await k.execute(a.requestId, a.ref);
    } finally {
      await k.govern(restore);
    }
    for (const r of [viaIntake, viaExecute]) {
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED' });
      expect(r.json.receipt).toBeUndefined();
      // no target, no parameters, no lifecycle detail (R11.12). Identifiers are removed first: a random UUID can contain "1250" by chance.
      expect(r.text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '')).not.toMatch(/TCK-1042|1250|GBP|SUSPENDED|REVOKED/i);
    }
    expect(await k.refundRows()).toBe(rowsBefore);
    expect(await evidenceCount(a.requestId)).toBe(evidenceBefore);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'RECEIPT_WITHHELD'`, [a.requestId])).toBe(2);
    expect(await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_RELEASE' and decision = 'DENY'`, [a.requestId])).toBe(2);
    // Authorization is checked fresh every time: once it returns, so does the receipt.
    const back = await h.post(retryBody(a), { ref: a.ref });
    expect(JSON.stringify(back.json.receipt)).toBe(JSON.stringify(a.receipt));
  });
});

describe('lookups never return a receipt, and are scoped', () => {
  it('status by id and by key for an EXECUTED write: status metadata only, and nothing from another requester', async () => {
    const a = await executedRefund();
    for (const [kind, value] of [['id', a.requestId], ['key', a.key]] as const) {
      const r = await k.lookup(kind, value, a.ref);
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED', outcome_reference: a.receipt.outcome_reference });
      expect(r.json.receipt).toBeUndefined();
      expect(r.text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '')).not.toMatch(/TCK-1042|1250|GBP|operation_type|REFUND_REQUEST/); // identifiers removed first: a random UUID can contain "1250"
    }
    const other = await h.ref('demo-admin');
    expect((await k.lookup('id', a.requestId, other)).status).toBe(404);
    expect((await k.lookup('key', a.key, other)).status).toBe(404);
  });
});

describe('H-02 retry contract, write cases', () => {
  it('EXECUTED write: receipt. EXECUTED read: status only. AWAITING/AUTHORIZED: current status. Expired reference: never resolves to the original', async () => {
    const w = await executedRefund();
    expect((await h.post(retryBody(w), { ref: w.ref })).json.receipt).toBeDefined();

    const readBody = h.body({ params: { recordId: 'TCK-1043' } });
    const readRef = await h.ref();
    const read1 = await h.post(readBody, { ref: readRef });
    expect(read1.json.records).toHaveLength(1);
    const read2 = await h.post(readBody, { ref: readRef });
    expect(read2.json).toMatchObject({ status: 'EXECUTED', replay: true });
    expect(read2.json.receipt).toBeUndefined();
    expect(read2.json.records).toBeUndefined();

    const pending = await k.submit();
    expect((await h.post(k.refundBody({ idempotency_key: pending.key }), { ref: pending.ref })).json).toMatchObject({ status: 'AWAITING_APPROVAL', replay: true });
    await k.decide(pending.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: pending.digest });
    const auth = await h.post(k.refundBody({ idempotency_key: pending.key }), { ref: pending.ref });
    expect(auth.json).toMatchObject({ status: 'AUTHORIZED', replay: true });
    expect(auth.json.receipt).toBeUndefined();

    const expired = await h.ref('demo-requester', { ttlSeconds: -30 });
    const stale = await h.post(retryBody(w), { ref: expired });
    expect(stale.json.request_id).not.toBe(w.requestId);
    expect(stale.json).toMatchObject({ status: 'INCOMPLETE', primary_reason_code: 'GOVERNANCE_CONTEXT_INCOMPLETE' });
    expect(stale.json.receipt).toBeUndefined();
  });
});

describe('H-10 a completed read is never delivered again, through any path', () => {
  it('retry, lookup by key and /execute return status and outcome reference only', async () => {
    const body = h.body({ params: { recordId: 'TCK-1042' } });
    const ref = await h.ref();
    const first = await h.post(body, { ref });
    const id = first.json.request_id as string;
    const results = [
      await h.post(body, { ref }),
      await k.lookup('key', body.idempotency_key as string, ref),
      await k.lookup('id', id, ref),
      await k.execute(id, ref),
    ];
    for (const r of results) {
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ request_id: id, status: 'EXECUTED' });
      expect(r.json.outcome_reference).toEqual(expect.any(String));
      expect(r.json.records).toBeUndefined();
      expect(r.json.receipt).toBeUndefined();
      expect(r.text).not.toMatch(/Damaged item|alex\.synthetic|ticket_id/);
    }
    expect(results[3]!.json.primary_reason_code).toBe('ACTION_ALREADY_EXECUTED');
  });
});

describe('receipt recheck failures never release a receipt', () => {
  it('if the Re-evaluation Record cannot be written, the retry still says ACTION_ALREADY_EXECUTED but returns no receipt, and writes nothing', async () => {
    const a = await executedRefund();
    const reevalBefore = await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_RELEASE'`, [a.requestId]);
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let viaIntake, viaExecute;
    try {
      viaIntake = await h.post(retryBody(a), { ref: a.ref });
      viaExecute = await k.execute(a.requestId, a.ref);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    for (const r of [viaIntake, viaExecute]) {
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED' });
      expect(r.json.receipt).toBeUndefined();
      expect(r.text).not.toContain('TCK-1042');
    }
    expect(await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_RELEASE'`, [a.requestId])).toBe(reevalBefore); // rolled back to the savepoint
    expect(await k.refundRows(a.requestId)).toBe(1);
  });

  it('if the policy engine fails during the recheck, the retry is a transient response-only error with no receipt', async () => {
    const a = await executedRefund();
    const f = await startHarness({ evaluate: () => { throw new Error('engine down'); } });
    try {
      const r = await f.post(f.body({ ...retryBody(a), idempotency_key: a.key, environment_generation: f.generation }) as any, { ref: a.ref });
      expect(r.status).toBe(503);
      expect(r.json.receipt).toBeUndefined();
      expect(r.text).not.toContain('TCK-1042');
    } finally {
      await f.close();
    }
  });
});

// S2 closeout decision 1: when the required recheck record cannot be durably written, the receipt is withheld. The response may be
// status-only ACTION_ALREADY_EXECUTED only because durable evidence confirms the execution and the caller is currently
// authenticated and authorized for status metadata. The failure is not an authorization denial, the completed operation is not
// altered, and a later retry, once the record can be written, returns the original receipt.
describe('receipt withheld because the required recheck record cannot be written (audit-write failure)', () => {
  /** Everything about the completed operation that must not change. Audit and decision rows are counted separately. */
  async function operationState(requestId: string) {
    return {
      request: await k.one('select status, previous_status, primary_reason_code, request_digest, material_params, correlation_id from action_requests where id = $1', [requestId]),
      approval: await k.one('select id, status, consumed_at, invalidation_reason, expires_at from approvals where request_id = $1', [requestId]),
      receipt: await k.one('select * from operation_receipts where request_id = $1', [requestId]),
      refundRows: await k.refundRows(requestId),
      attempts: await k.count('select count(*) n from execution_attempts where request_id = $1', [requestId]),
      committedAttempts: await k.count(`select count(*) n from execution_attempts where request_id = $1 and outcome = 'COMMITTED'`, [requestId]),
      evidence: await k.count(`select count(*) n from audit_events where request_id = $1 and action in ('EXECUTION_INTENT','TOOL_CALL','EXECUTION_COMMITTED')`, [requestId]),
      decisions: await k.count('select count(*) n from decisions where request_id = $1', [requestId]),
      denials: await k.count(`select count(*) n from decisions where request_id = $1 and kind = 'REEVAL_RELEASE' and decision = 'DENY'`, [requestId]),
    };
  }
  const receiptEvents = (requestId: string, action: string) => k.count('select count(*) n from audit_events where request_id = $1 and action = $2', [requestId, action]);

  it('status only while the record cannot be written, nothing about the operation changes, and a later retry returns the ORIGINAL receipt', async () => {
    const a = await executedRefund();
    const original = JSON.stringify(a.receipt);
    const before = await operationState(a.requestId);

    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let viaIntake, viaExecute, byId, byKey;
    try {
      viaIntake = await h.post(retryBody(a), { ref: a.ref });
      viaExecute = await k.execute(a.requestId, a.ref);
      byId = await k.lookup('id', a.requestId, a.ref);
      byKey = await k.lookup('key', a.key, a.ref);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }

    for (const r of [viaIntake, viaExecute]) {
      expect(r.status).toBe(200);
      // status-only, and still truthful: the execution is confirmed by durable evidence, and the caller was authenticated for it
      expect(r.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED', decision: 'ALLOW', replay: true });
      expect(r.json.outcome_reference).toBe(a.receipt.outcome_reference);
      expect(r.json.receipt).toBeUndefined();
      expect(r.text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '')).not.toMatch(/TCK-1042|1250|GBP|operation_type|completed_at|REFUND_REQUEST|receipt/i); // no receipt field, no target, no parameter
      expect(r.text).not.toMatch(/DENY|withheld|not authorized|AUDIT_WRITE_FAILED/i); // it is not presented as a denial, nor as a failure of the operation
      expect(r.headers['cache-control']).toContain('no-store');
    }
    for (const l of [byId, byKey]) {
      expect(l.status).toBe(200);
      expect(l.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED' });
      expect(l.json.receipt).toBeUndefined(); // lookups stay receipt-free
    }

    // The completed operation is exactly as it was: no effect, no consumption, no execution evidence, no new attempt, and the
    // audit failure was NOT converted into a recorded authorization denial.
    expect(await operationState(a.requestId)).toEqual(before);
    expect(await receiptEvents(a.requestId, 'RECEIPT_WITHHELD')).toBe(0);
    expect(await receiptEvents(a.requestId, 'RECEIPT_RETURNED')).toBe(0);

    // Recovery: once the record can be written, an authorized retry returns the original receipt, byte for byte.
    const viaIntake2 = await h.post(retryBody(a), { ref: await h.ref() });
    const viaExecute2 = await k.execute(a.requestId, a.ref);
    for (const r of [viaIntake2, viaExecute2]) {
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.json.receipt)).toBe(original);
      expect(r.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED' });
    }
    expect(await receiptEvents(a.requestId, 'RECEIPT_RETURNED')).toBe(2); // each returned receipt is recorded, now that it can be
    const after = await operationState(a.requestId);
    expect({ ...after, decisions: undefined }).toEqual({ ...before, decisions: undefined });
    expect(after.decisions).toBe(before.decisions + 2); // only the two Re-evaluation Records of the successful retries are new
    expect(after.refundRows).toBe(1);
  });

  it('status-only needs current authentication: a bad integration key or an invalid reference gets no status either', async () => {
    const a = await executedRefund();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    try {
      const noKey = await k.execute(a.requestId, a.ref, undefined, null);
      const badKey = await k.execute(a.requestId, a.ref, undefined, 'itk_not-the-real-integration-key-value');
      const badRef = await k.execute(a.requestId, 'pgg_rsr_' + 'Z'.repeat(43));
      const otherRequester = await k.execute(a.requestId, await h.ref('demo-admin'));
      const intakeBadRef = await h.post(retryBody(a), { ref: 'pgg_rsr_' + 'Z'.repeat(43) });
      for (const r of [noKey, badKey, badRef, otherRequester]) {
        expect(r.status).toBeGreaterThanOrEqual(401);
        expect(r.text).not.toMatch(new RegExp(`${a.requestId}|EXECUTED|${a.receipt.outcome_reference}|TCK-1042`));
      }
      // An invalid reference is never resolved to the original. With audit down it cannot even be recorded as an INCOMPLETE request,
      // so the answer fails closed: AUDIT_WRITE_FAILED, with nothing about the original in it.
      expect(intakeBadRef.json?.request_id).not.toBe(a.requestId);
      expect(intakeBadRef.json?.status).not.toBe('EXECUTED');
      expect(intakeBadRef.text).not.toMatch(new RegExp(`${a.requestId}|TCK-1042|${a.receipt.outcome_reference}`));
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
  });

  it('a genuine authorization loss at the same time is not hidden or confused with the audit failure: still no receipt, and after both recover, authorization decides', async () => {
    const a = await executedRefund();
    const before = await operationState(a.requestId);
    await k.govern(`update permissions set status = 'REVOKED' where id = '00000000-0000-4000-8000-000000000203'`);
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let during;
    try {
      during = await h.post(retryBody(a), { ref: a.ref });
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(during.json.receipt).toBeUndefined();
    expect(during.json).toMatchObject({ status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED' });
    expect(during.text).not.toMatch(/TCK-1042|REVOKED|permission/i);
    expect(await operationState(a.requestId)).toEqual(before);

    const stillDenied = await h.post(retryBody(a), { ref: a.ref }); // audit is back, authorization is still gone
    expect(stillDenied.json.receipt).toBeUndefined();
    expect(await receiptEvents(a.requestId, 'RECEIPT_WITHHELD')).toBe(1); // NOW it is a recorded, confirmed denial
    await k.govern(`update permissions set status = 'ACTIVE' where id = '00000000-0000-4000-8000-000000000203'`);
    const back = await h.post(retryBody(a), { ref: a.ref });
    expect(JSON.stringify(back.json.receipt)).toBe(JSON.stringify(a.receipt));
  });

  it('the audit failure is not remembered: a retry that fails to record leaves no state that blocks a later one, however many times it happens', async () => {
    const a = await executedRefund();
    for (let i = 0; i < 3; i++) {
      await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
      try {
        expect((await h.post(retryBody(a), { ref: a.ref })).json.receipt).toBeUndefined();
      } finally {
        await h.owner('GRANT INSERT ON audit_events TO pgg_app');
      }
      expect(JSON.stringify((await k.execute(a.requestId, a.ref)).json.receipt)).toBe(JSON.stringify(a.receipt));
    }
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect(await k.count(`select count(*) n from execution_attempts where request_id = $1 and outcome = 'COMMITTED'`, [a.requestId])).toBe(1);
  });
});

describe('P-03 and P-04 isolation and session refresh', () => {
  it('P-03: two integrations (and two requesters) using the same key are independent and lookups never cross', async () => {
    const otherIntegration = P03_INTEGRATION;
    const otherKey = 'second-integration-key-for-p03-isolation-test';
    if (!(await k.count('select count(*) n from integrations where id = $1', [otherIntegration]))) {
      await h.owner(
        `select pg_advisory_xact_lock(5201);
         insert into integrations (id, name, description, agent_id, key_hash, status)
         values ('${otherIntegration}', 'Second test integration (P-03)', 'test only', '${IDS.agent}', '${hashKey(otherKey)}', 'ACTIVE')`,
      );
    }
    await k.govern(`update integrations set status = 'ACTIVE' where id = '${otherIntegration}'`);
    const key = k.newKey();
    const refA = await h.ref('demo-requester');
    const refB = await h.ref('demo-requester', { integrationId: otherIntegration });
    const a = await h.post(k.refundBody({ idempotency_key: key }), { ref: refA });
    const b = await h.post(k.refundBody({ idempotency_key: key }, { amount_minor: '777' }), { ref: refB, key: otherKey }); // different parameters, same key
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.json.error).toBeUndefined(); // no IDEMPOTENCY_KEY_CONFLICT across integrations
    expect(b.json.request_id).not.toBe(a.json.request_id);
    // each integration sees only its own request
    const viaB = await h.app.inject({ method: 'GET', url: `/gw/v1/actions/${a.json.request_id}/status`, headers: { authorization: `Bearer ${otherKey}`, 'x-pgg-requester-session': refB } });
    expect(viaB.statusCode).toBe(404);
    const viaA = await h.app.inject({ method: 'GET', url: `/gw/v1/actions/by-key/${key}/status`, headers: { authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': refA } });
    expect(JSON.parse(viaA.body).request_id).toBe(a.json.request_id);
    // a reference issued for one integration is not valid at the other
    const crossed = await h.post(k.refundBody({ idempotency_key: k.newKey() }), { ref: refB });
    expect(crossed.json).toMatchObject({ status: 'INCOMPLETE', primary_reason_code: 'GOVERNANCE_CONTEXT_INCOMPLETE' });
  });

  it('P-04: a session refreshed between submission and retry still resolves to the original, at every stage of the refund', async () => {
    const s = await k.submit({ ref: await h.ref() });
    const again = (r: string) => h.post(k.refundBody({ idempotency_key: s.key }), { ref: r });
    expect((await again(await h.ref())).json).toMatchObject({ request_id: s.requestId, status: 'AWAITING_APPROVAL', replay: true });
    await k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
    const exec = await k.execute(s.requestId, await h.ref());
    expect(exec.json.status).toBe('EXECUTED');
    const final = await again(await h.ref());
    expect(final.json).toMatchObject({ request_id: s.requestId, status: 'EXECUTED', replay: true });
    expect(JSON.stringify(final.json.receipt)).toBe(JSON.stringify(exec.json.receipt));
    expect(await k.refundRows(s.requestId)).toBe(1);
  });
});
