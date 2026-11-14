import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFaultDb, type FaultPlan } from './faults';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

// Task 11.2: uncertain-commit reconciliation (R31.8, design 3.6) for the commit point AND for intake.
const open: Harness[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
});
async function withFault(plan: FaultPlan, recheckMs = 100) {
  const h = await startHarness({ recheckMs }, {}, { makeDb: (url) => createFaultDb(url, plan, { max: 10 }) });
  open.push(h);
  return { h, k: refundKit(h) };
}

describe('K-02 committed, but the response was dropped', () => {
  it('execute: the server finds the attempt, reports ACTION_ALREADY_EXECUTED, and one retry-by-key, one lookup and one more execute all agree on one row', async () => {
    const { h, k } = await withFault({ kind: 'dropResponseAfterCommit', when: /insert into "?operation_receipts"?/i });
    const a = await k.authorized();
    const dropped = await k.execute(a.requestId, a.ref);
    expect(dropped.status).toBe(200);
    expect(dropped.json).toMatchObject({ status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED', replay: true });
    expect(dropped.json.receipt).toMatchObject({ request_id: a.requestId, target_ref: 'TCK-1042' }); // returned only after the fresh recheck
    expect(await k.refundRows(a.requestId)).toBe(1);

    const again = await h.post(k.refundBody({ idempotency_key: a.key }), { ref: a.ref }); // same key, same parameters
    expect(again.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED' });
    expect(again.json.receipt).toEqual(dropped.json.receipt);
    const byKey = await k.lookup('key', a.key, a.ref);
    expect(byKey.json).toMatchObject({ request_id: a.requestId, status: 'EXECUTED' });
    expect(byKey.json.receipt).toBeUndefined(); // lookups never return a receipt
    expect((await k.execute(a.requestId, a.ref)).json.primary_reason_code).toBe('ACTION_ALREADY_EXECUTED');
    expect(await k.refundRows()).toBeGreaterThanOrEqual(1);
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [a.requestId])).toBe(1);
  });

  it('intake (R31.8): a committed-but-unacknowledged ALLOW read returns the committed status, never the lost records, and never reads twice', async () => {
    const { h, k } = await withFault({ kind: 'dropResponseAfterCommit', when: /idempotency_mappings/i });
    const body = h.body({ params: { recordId: 'TCK-1042' } });
    const first = await h.post(body, { ref: await h.ref() });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ status: 'EXECUTED', replay: true });
    expect(first.json.records).toBeUndefined(); // the lost response is not reconstructed
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1);
    expect(await k.count(`select count(*) n from audit_events a join action_requests r on r.id = a.request_id where r.idempotency_key = $1 and a.action = 'DATA_ACCESS'`, [body.idempotency_key])).toBe(1);
    const retry = await h.post(body, { ref: await h.ref() });
    expect(retry.json).toMatchObject({ request_id: first.json.request_id, status: 'EXECUTED', replay: true });
    expect(retry.json.records).toBeUndefined();
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1);
  });

  it('intake: a committed-but-unacknowledged refund request resolves to its one request and one task', async () => {
    const { h, k } = await withFault({ kind: 'dropResponseAfterCommit', when: /idempotency_mappings/i });
    const key = k.newKey();
    const r = await h.post(k.refundBody({ idempotency_key: key }), { ref: await h.ref() });
    expect(r.json).toMatchObject({ status: 'AWAITING_APPROVAL', replay: true });
    expect(await k.count('select count(*) n from approval_tasks t join action_requests q on q.id = t.request_id where q.idempotency_key = $1', [key])).toBe(1);
  });
});

describe('an outcome that cannot yet be resolved is never reported as success or as rollback', () => {
  it('execute: COMMIT is still in flight after the connection error. The answer is outcome_unconfirmed, a retry sees ACTION_IN_PROGRESS, and once it lands there is exactly one effect', async () => {
    // Separate from the committed-but-response-lost case above: here the COMMIT has NOT happened. It is held behind a gate this test opens,
    // so nothing depends on how long a step takes, and the test shows from the database that the transaction is unresolved at each assertion.
    let openGate!: () => void;
    const gate = new Promise<void>((r) => { openGate = r; });
    const { h, k } = await withFault({ kind: 'delayCommit', when: /insert into "?operation_receipts"?/i, ms: 0, holdUntil: gate }, 150);
    const unresolved = () => h.owner<{ pid: number }>(`select pid from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and backend_xid is not null`);
    const a = await k.authorized();
    const first = await k.execute(a.requestId, a.ref);
    expect(first.status).toBe(504);
    expect(first.json.error).toBe('outcome_unconfirmed');
    expect(first.json.status).toBeUndefined(); // no success claimed
    expect(first.json.receipt).toBeUndefined();
    // Proof the outcome is unresolved right now: a server transaction that has written is still open (neither committed nor rolled back), so
    // the missing rows are NOT evidence of rollback. It still holds the request row.
    expect(await unresolved()).toHaveLength(1);
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect((await k.approvalOf(a.requestId))!.status).toBe('APPROVED'); // not consumed yet
    const during = await k.execute(a.requestId, a.ref);
    expect(during.status).toBe(409);
    expect(during.json.error).toBe('ACTION_IN_PROGRESS');
    expect(await unresolved()).toHaveLength(1); // still unresolved after the retry
    expect(await k.refundRows(a.requestId)).toBe(0);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [a.requestId])).toBe(0);

    openGate(); // the held COMMIT is forwarded now
    await vi.waitFor(async () => expect(await k.refundRows(a.requestId)).toBe(1), { timeout: 10_000, interval: 50 });
    expect(await unresolved()).toHaveLength(0);
    const after = await k.execute(a.requestId, a.ref);
    expect(after.json).toMatchObject({ status: 'EXECUTED', primary_reason_code: 'ACTION_ALREADY_EXECUTED' });
    expect(after.json.receipt).toBeDefined();
    expect(await k.refundRows(a.requestId)).toBe(1);
    expect((await k.approvalOf(a.requestId))!.status).toBe('CONSUMED');
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EXECUTION_COMMITTED'`, [a.requestId])).toBe(1);
    void h;
  }, 30_000);

  it('intake: COMMIT still in flight. outcome_unconfirmed, then ACTION_IN_PROGRESS for the same key, then it resolves to the one original request', async () => {
    // The real COMMIT is held behind a gate this test opens. Nothing in the test depends on how long a step takes: while the gate is
    // closed the COMMIT cannot land, and the test shows that from the database itself (an open, written-to server transaction).
    let openGate!: () => void;
    const gate = new Promise<void>((r) => { openGate = r; });
    const { h, k } = await withFault({ kind: 'delayCommit', when: /idempotency_mappings/i, ms: 0, holdUntil: gate }, 150);
    const unresolved = () => h.owner<{ pid: number }>(`select pid from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and backend_xid is not null`);
    const body = k.refundBody();
    const ref = await h.ref();
    const first = await h.post(body, { ref });
    expect(first.status).toBe(504);
    expect(first.json.error).toBe('outcome_unconfirmed');
    expect(first.json.request_id).toBeUndefined();
    // Proof that the outcome is genuinely unresolved when the response is asserted: a server-side transaction that has written is still open, not committed, not rolled back.
    expect(await unresolved()).toHaveLength(1);
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(0); // not visible yet

    const during = await h.post(body, { ref }); // same key while the first is uncommitted: waits, then times out
    expect(during.status).toBe(409);
    expect(during.json.error).toBe('ACTION_IN_PROGRESS');
    expect(await unresolved()).toHaveLength(1); // still unresolved after the second request
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(0);

    openGate(); // the delayed COMMIT is now forwarded
    await vi.waitFor(async () => expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1), { timeout: 10_000, interval: 50 });
    const resolved = await h.post(body, { ref });
    expect(resolved.status).toBe(200);
    expect(resolved.json).toMatchObject({ status: 'AWAITING_APPROVAL', replay: true });
    expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1);
    expect(await k.count('select count(*) n from approval_tasks t join action_requests q on q.id = t.request_id where q.idempotency_key = $1', [body.idempotency_key])).toBe(1);
  }, 30_000);

  it('a lookup of the unresolved request by key is not-found until it lands, then returns status only', async () => {
    // The COMMIT is held behind a gate this test opens, so no step depends on how long anything takes. The test shows from the database that the
    // transaction is still unresolved when the lookup answers not-found; only after the gate opens and the request is visible does the lookup find it.
    let openGate!: () => void;
    const gate = new Promise<void>((r) => { openGate = r; });
    const { h, k } = await withFault({ kind: 'delayCommit', when: /idempotency_mappings/i, ms: 0, holdUntil: gate }, 100);
    const unresolved = () => h.owner<{ pid: number }>(`select pid from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and backend_xid is not null`);
    const body = k.refundBody();
    const ref = await h.ref();
    expect((await h.post(body, { ref })).status).toBe(504);
    expect(await unresolved()).toHaveLength(1); // the transaction has written and neither committed nor rolled back
    expect((await k.lookup('key', body.idempotency_key as string, ref)).status).toBe(404);
    expect(await unresolved()).toHaveLength(1); // still unresolved when the not-found was returned
    openGate();
    await vi.waitFor(async () => expect(await k.count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1), { timeout: 10_000, interval: 50 });
    expect(await unresolved()).toHaveLength(0);
    const found = await k.lookup('key', body.idempotency_key as string, ref);
    expect(found.status).toBe(200);
    expect(found.json.receipt).toBeUndefined();
  }, 30_000);
});
