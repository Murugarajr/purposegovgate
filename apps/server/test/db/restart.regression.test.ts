import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

// S2 closeout decision 3, gateway side. When the agent restarts it loses its keys, so anything it sends afterwards carries a NEW
// idempotency key. The gateway must make sure that a lost correlation memory can never turn a completed or pending refund into a
// second effect: a new request is a new operation, and it needs its own approval before anything runs.
let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
afterAll(async () => h.close());

describe('a completed refund, then a "restarted agent" asks again with a fresh key', () => {
  it('creates a separate pending request that cannot run on its own, cannot borrow the first approval, and leaves the first refund alone', async () => {
    const first = await k.authorized();
    const done = await k.execute(first.requestId, first.ref);
    expect(done.json.status).toBe('EXECUTED');
    const totalBefore = await k.refundRows();
    const receipt = JSON.stringify(done.json.receipt);

    // The restarted agent has lost the key and sends the same business parameters under a new key and a new session.
    const second = await k.submit();
    expect(second.requestId).not.toBe(first.requestId);
    expect(second.key).not.toBe(first.key);
    expect(second.body).toMatchObject({ status: 'AWAITING_APPROVAL', replay: false });

    // Nothing can run: no approval for it yet, so execute does nothing, and the first approval (consumed) cannot be reused.
    expect((await k.execute(second.requestId, second.ref)).json).toMatchObject({ status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED' });
    const borrowed = await k.execute(second.requestId, second.ref, first.approval!.id);
    expect(borrowed.status).toBe(409);
    expect(borrowed.json.error).toBe('APPROVAL_ALREADY_USED');
    expect(await k.refundRows()).toBe(totalBefore);

    // The original is untouched: still one row, still the same receipt on a matching retry, still no new effect.
    const retry = await h.post(k.refundBody({ idempotency_key: first.key }), { ref: await h.ref() });
    expect(JSON.stringify(retry.json.receipt)).toBe(receipt);
    expect(retry.json.request_id).toBe(first.requestId);
    expect(await k.refundRows(first.requestId)).toBe(1);
    expect((await k.execute(first.requestId, first.ref)).json.primary_reason_code).toBe('ACTION_ALREADY_EXECUTED');
    expect(await k.refundRows()).toBe(totalBefore);

    // Only an explicit, separate approval of the NEW request lets a second refund happen, and then it is exactly one more.
    await k.decide(second.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: second.digest });
    expect((await k.execute(second.requestId, second.ref)).json.status).toBe('EXECUTED');
    expect(await k.refundRows()).toBe(totalBefore + 1);
    expect(await k.refundRows(first.requestId)).toBe(1);
    expect(await k.refundRows(second.requestId)).toBe(1);
  });
});

describe('a pending refund, then a "restarted agent" asks again with a fresh key', () => {
  it('two independent pending requests: approving one never authorizes the other, and each can produce at most its own single effect', async () => {
    const original = await k.submit();
    const replacement = await k.submit(); // what a restarted agent would send: same parameters, new key

    await k.decide(original.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: original.digest });
    // The replacement is not authorized by the original's approval, however it is presented.
    expect((await k.execute(replacement.requestId, replacement.ref)).json.status).toBe('AWAITING_APPROVAL');
    const approvalOfOriginal = (await k.approvalOf(original.requestId))!.id;
    expect((await k.execute(replacement.requestId, replacement.ref, approvalOfOriginal)).json.error).toBe('APPROVAL_REQUEST_MISMATCH');
    expect(await k.refundRows(replacement.requestId)).toBe(0);

    expect((await k.execute(original.requestId, original.ref)).json.status).toBe('EXECUTED');
    expect(await k.refundRows(original.requestId)).toBe(1);
    expect(await k.refundRows(replacement.requestId)).toBe(0); // still waiting for its own approval

    // Rejecting the replacement ends it without touching the original's completed effect.
    await k.decide(replacement.taskId, 'demo-business-owner', { decision: 'REJECT', request_digest: replacement.digest });
    expect((await k.execute(replacement.requestId, replacement.ref)).json).toMatchObject({ status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED' });
    expect(await k.refundRows(replacement.requestId)).toBe(0);
    expect(await k.refundRows(original.requestId)).toBe(1);
  });

  it('the idempotency scope is the requester\'s, so a lost key can be neither guessed nor reused by anyone else', async () => {
    const mine = await k.submit();
    const other = await h.ref('demo-admin');
    expect((await k.lookup('key', mine.key, other)).status).toBe(404); // a different requester cannot resolve it
    expect((await k.lookup('id', mine.requestId, other)).status).toBe(404);
    const theirs = await h.post(k.refundBody({ idempotency_key: mine.key }, { amount_minor: '999' }), { ref: other }); // same key, other requester
    expect(theirs.json.request_id).not.toBe(mine.requestId);
    expect(theirs.json.error).toBeUndefined();
  });
});
