import { describe, expect, it, vi } from 'vitest';
import { loadCatalog } from '../src/catalog';
import type { GatewayClient, GatewayReply } from '../src/gateway-client';
import { routeIntent } from '../src/intents';
import { AgentRuntime } from '../src/runtime';

// S2 closeout decision 3. The agent has no database by design, so a restart loses its correlation memory. After that it must
// say plainly that it cannot recover the operation, and it must never create a refund, send a request or generate a key because
// the user used retry-like words. A genuinely new refund is a deliberate, explicit act, distinguishable from a retry.
const catalog = loadCatalog();
const GEN = '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f6';
const ALICE = 'a'.repeat(64);
const refN = (() => { let n = 0; return () => `pgg_rsr_restart-test-reference-${++n}-not-real`; })(); // check-secrets:allow deliberate fake value

const awaiting = (id: string): GatewayReply => ({ status: 200, json: { request_id: id, decision: 'REQUIRE_APPROVAL', status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED', explanation: 'x', replay: false } });
const RECEIPT = { request_id: 'req-1', outcome_reference: 'evt-1', operation_type: 'REFUND_REQUEST', completed_at: '2026-11-13T21:00:00.000Z', completion_status: 'COMPLETED', target_ref: 'TCK-1042' };

function world() {
  const gw = { submit: vi.fn(), statusByKey: vi.fn(), execute: vi.fn() };
  const boot = () => new AgentRuntime({ gateway: gw as unknown as Pick<GatewayClient, 'submit' | 'statusByKey' | 'execute'>, catalog, sleep: async () => {} });
  const say = (rt: AgentRuntime, message: string, handle = ALICE) => rt.handleTurn({ message, requesterRef: refN(), generation: GEN, handle });
  const calls = () => gw.submit.mock.calls.length + gw.statusByKey.mock.calls.length + gw.execute.mock.calls.length;
  return { gw, boot, say, calls };
}

describe('retry-like language is never a new refund', () => {
  it.each([
    ['retry refund £12.50 for TCK-1042', { kind: 'REFUND_RETRY', amountMinor: '1250', target: 'TCK-1042' }],
    ['refund £12.50 for TCK-1042 again', { kind: 'REFUND_RETRY', amountMinor: '1250', target: 'TCK-1042' }],
    ['try the refund again', { kind: 'REFUND_RETRY', amountMinor: undefined, target: undefined }],
    ['resubmit my refund for TCK-1042', { kind: 'REFUND_RETRY', amountMinor: undefined, target: 'TCK-1042' }],
    ["the refund didn't go through", { kind: 'REFUND_RETRY', amountMinor: undefined, target: undefined }],
    ['redo the £3.00 refund on TCK-1043', { kind: 'REFUND_RETRY', amountMinor: '300', target: 'TCK-1043' }],
  ])('%s', (message, expected) => {
    expect(routeIntent(message)).toEqual(expected);
  });

  it.each([
    ['New refund £12.50 for TCK-1042', true],
    ['another refund of £12.50 for TCK-1042', true],
    ['a separate refund for £4 on TCK-1044', true],
    ['Refund £12.50 for TCK-1042', false],
  ])('%s: explicitNew=%s', (message, explicitNew) => {
    expect(routeIntent(message)).toMatchObject({ kind: 'REFUND_REQUEST', explicitNew });
  });

  it('"check", "status" and similar never create anything either', () => {
    for (const m of ['check my refund', 'refund status', 'any update on my refund?', 'has my refund been approved']) expect(routeIntent(m).kind).toBe('REFUND_CHECK');
  });
});

describe('after the agent restarts (all correlation memory gone)', () => {
  it('a PENDING refund: "check my refund" says it cannot recover it, and sends, executes and generates nothing', async () => {
    const { gw, boot, say, calls } = world();
    gw.submit.mockResolvedValue(awaiting('req-1'));
    const before = boot();
    await say(before, 'Refund £12.50 for TCK-1042');
    const originalKey = gw.submit.mock.calls[0]![0].idempotency_key as string;
    const submitsBefore = gw.submit.mock.calls.length;

    const after = boot(); // restart
    const callsBefore = calls();
    const r = await say(after, 'check my refund');
    expect(r.outcome).toBe('NOT_RECOVERABLE');
    expect(r.reply).toMatch(/no record of that refund request/);
    expect(r.reply).toMatch(/cannot recover/);
    expect(r.reply).toMatch(/not sent, changed or repeated anything/);
    expect(r.reply).toMatch(/Requests page/);
    expect(calls()).toBe(callsBefore); // not one gateway call: no submit, no status, no execute
    expect(gw.submit.mock.calls.length).toBe(submitsBefore);
    expect(after.pendingRefundCount).toBe(0);
    expect(after.unresolvedCount).toBe(0);
    expect(new Set(gw.submit.mock.calls.map((c) => c[0].idempotency_key))).toEqual(new Set([originalKey])); // no replacement key exists
  });

  it.each(['retry refund £12.50 for TCK-1042', 'refund £12.50 for TCK-1042 again', 'resubmit my refund', "my refund didn't go through", 'redo the refund'])(
    'a PENDING refund, retry-like words ("%s"): nothing is submitted, no key is generated, and the user is told how to make a new one deliberately',
    async (message) => {
      const { gw, boot, say, calls } = world();
      gw.submit.mockResolvedValue(awaiting('req-1'));
      await say(boot(), 'Refund £12.50 for TCK-1042');
      const after = boot();
      const callsBefore = calls();
      const r = await say(after, message);
      expect(r.outcome).toBe('NOT_RECOVERABLE');
      expect(r.reply).toMatch(/New refund/);
      expect(calls()).toBe(callsBefore);
      expect(after.pendingRefundCount).toBe(0);
    },
  );

  it('a COMPLETED refund: the same retry words cannot become a second effect, because nothing is sent at all', async () => {
    const { gw, boot, say, calls } = world();
    gw.submit.mockResolvedValue(awaiting('req-1'));
    const before = boot();
    await say(before, 'Refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce({ status: 200, json: { request_id: 'req-1', status: 'AUTHORIZED', decision: 'REQUIRE_APPROVAL', replay: true } });
    gw.execute.mockResolvedValueOnce({ status: 200, json: { request_id: 'req-1', decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, replay: false, receipt: RECEIPT } });
    expect((await say(before, 'check my refund')).outcome).toBe('COMPLETED');
    const executesBefore = gw.execute.mock.calls.length;

    const after = boot(); // restart after completion
    const callsBefore = calls();
    for (const m of ['check my refund', 'retry refund £12.50 for TCK-1042', 'refund £12.50 for TCK-1042 again', 'did my refund go through']) {
      const r = await say(after, m);
      expect(r.outcome, m).toBe('NOT_RECOVERABLE');
      expect(r.receipt).toBeUndefined();
    }
    expect(calls()).toBe(callsBefore);
    expect(gw.execute.mock.calls.length).toBe(executesBefore); // no second execute, hence no second effect
  });

  it('never chooses among several remembered matches: with two it asks, and the restart-free path is unchanged', async () => {
    const { gw, boot, say } = world();
    gw.submit.mockResolvedValueOnce(awaiting('req-1')).mockResolvedValueOnce(awaiting('req-2'));
    const rt = boot();
    await say(rt, 'Refund £12.50 for TCK-1042');
    await say(rt, 'New refund £12.50 for TCK-1042'); // an explicit second one for the SAME amount and ticket
    expect(rt.pendingRefundCount).toBe(2);
    const r = await say(rt, 'retry refund £12.50 for TCK-1042');
    expect(r.outcome).toBe('NEEDS_SELECTION');
    expect(r.reply).toMatch(/Which one do you mean/);
    expect(gw.statusByKey).not.toHaveBeenCalled();
    expect(gw.execute).not.toHaveBeenCalled();
  });
});

describe('a genuinely new refund is distinguishable from a retry', () => {
  it('after a restart, an explicit "New refund" creates a NEW operation: a new key, never the original one, labeled as separate', async () => {
    const { gw, boot, say } = world();
    gw.submit.mockResolvedValueOnce(awaiting('req-1')).mockResolvedValueOnce(awaiting('req-2'));
    await say(boot(), 'Refund £12.50 for TCK-1042');
    const original = gw.submit.mock.calls[0]![0];

    const after = boot();
    const r = await say(after, 'New refund £12.50 for TCK-1042');
    expect(r.outcome).toBe('AWAITING_APPROVAL');
    expect(r.reply).toMatch(/new, separate refund request/);
    const fresh = gw.submit.mock.calls[1]![0];
    expect(fresh.idempotency_key).not.toBe(original.idempotency_key);
    expect(fresh.correlation_id).not.toBe(original.correlation_id);
    expect(fresh.params).toEqual(original.params); // identical business parameters, yet a different operation by the user's explicit choice
    expect(r.action?.requestId).toBe('req-2');
  });

  it('without a restart, the identical plain request resolves to the original, and only "new" or "another" makes a second one', async () => {
    const { gw, boot, say } = world();
    gw.submit.mockResolvedValueOnce(awaiting('req-1')).mockResolvedValueOnce(awaiting('req-2'));
    gw.statusByKey.mockResolvedValue({ status: 200, json: { request_id: 'req-1', status: 'AWAITING_APPROVAL', decision: 'REQUIRE_APPROVAL', replay: true } });
    const rt = boot();
    await say(rt, 'Refund £12.50 for TCK-1042');
    await say(rt, 'Refund £12.50 for TCK-1042'); // the same words: the same operation
    expect(gw.submit).toHaveBeenCalledTimes(1);
    await say(rt, 'Another refund of £12.50 for TCK-1042');
    expect(gw.submit).toHaveBeenCalledTimes(2);
    expect(gw.submit.mock.calls[1]![0].idempotency_key).not.toBe(gw.submit.mock.calls[0]![0].idempotency_key);
  });

  it('a retry never reuses a key for a different amount or ticket, and never submits parameters it was not given', async () => {
    const { gw, boot, say } = world();
    gw.submit.mockResolvedValue(awaiting('req-1'));
    const rt = boot();
    await say(rt, 'Refund £12.50 for TCK-1042');
    const r = await say(rt, 'retry refund £99.00 for TCK-1043'); // matches nothing it remembers
    expect(r.outcome).toBe('NOT_RECOVERABLE');
    expect(gw.submit).toHaveBeenCalledTimes(1);
  });
});

describe('requester isolation of the restart message', () => {
  it('another requester asking to retry gets the same "no record", and cannot reach the first requester\'s operation', async () => {
    const { gw, boot, say, calls } = world();
    gw.submit.mockResolvedValue(awaiting('req-1'));
    const rt = boot();
    await say(rt, 'Refund £12.50 for TCK-1042', ALICE);
    const callsBefore = calls();
    const bob = await say(rt, 'retry refund £12.50 for TCK-1042', 'b'.repeat(64));
    expect(bob.outcome).toBe('NOT_RECOVERABLE');
    expect(calls()).toBe(callsBefore);
  });
});
