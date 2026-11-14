import { describe, expect, it, vi } from 'vitest';
import { loadCatalog } from '../src/catalog';
import { GatewayTransportError, type GatewayClient, type GatewayReply } from '../src/gateway-client';
import { formatGbp, parseGbpMinor } from '../src/intents';
import { AgentRuntime } from '../src/runtime';

const catalog = loadCatalog();
const GEN = '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f6';
const GEN2 = '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f7';
const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const refN = (n: number) => `pgg_rsr_fresh-reference-number-${n}-not-real`; // a different reference every turn, as the server issues // check-secrets:allow deliberate fake value
let n = 0;

const awaiting = (id = 'req-1'): GatewayReply => ({ status: 200, json: { request_id: id, decision: 'REQUIRE_APPROVAL', status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED', explanation: 'x', replay: false } });
const statusOf = (status: string, id = 'req-1'): GatewayReply => ({ status: 200, json: { request_id: id, decision: 'REQUIRE_APPROVAL', status, primary_reason_code: null, explanation: 'x', replay: true } });
const RECEIPT = { request_id: 'req-1', outcome_reference: 'evt-1', operation_type: 'REFUND_REQUEST', completed_at: '2026-11-13T21:00:00.000Z', completion_status: 'COMPLETED', target_ref: 'TCK-1042' };
const executedWith = (receipt: object | null = RECEIPT, replay = false): GatewayReply => ({
  status: 200, json: { request_id: 'req-1', decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: replay ? 'ACTION_ALREADY_EXECUTED' : null, explanation: 'ok', replay, ...(receipt ? { receipt } : {}) },
});
const transport = () => Promise.reject(new GatewayTransportError('timeout'));

function setup() {
  const gw = { submit: vi.fn(), statusByKey: vi.fn(), execute: vi.fn() };
  const rt = new AgentRuntime({ gateway: gw as unknown as Pick<GatewayClient, 'submit' | 'statusByKey' | 'execute'>, catalog, sleep: async () => {}, maxAttempts: 3 });
  const say = (message: string, handle = ALICE, generation = GEN) => rt.handleTurn({ message, requesterRef: refN(++n), generation, handle });
  return { gw, rt, say };
}

describe('amounts are parsed without floating point', () => {
  it.each([['Refund £12.50 for TCK-1042', '1250'], ['refund GBP 12.5 for TCK-1', '1250'], ['refund 12 pounds on TCK-2', '1200'], ['refund £0.99 TCK-3', '99'], ['refund £1234567.01 TCK-4', '123456701'], ['refund £0 TCK-5', null], ['refund soon TCK-6', null]])('%s', (msg, minor) => {
    expect(parseGbpMinor(msg)).toBe(minor);
  });
  it('formats minor units back', () => {
    expect(formatGbp('1250')).toBe('£12.50');
    expect(formatGbp('5')).toBe('£0.05');
  });
});

describe('12.1 the refund flow', () => {
  it('submits the right tool request, says it needs approval, and sends nothing else', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    const r = await say('New refund £12.50 for TCK-1042');
    expect(r.outcome).toBe('AWAITING_APPROVAL');
    expect(r.reply).toMatch(/needs approval from the Business Owner/);
    const body = gw.submit.mock.calls[0]![0];
    expect(body).toMatchObject({
      action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: catalog.tools.refund_request_tool!.id, operation: 'FINANCIAL', requested_fields: [],
      params: { amount_minor: '1250', currency: 'GBP', target_id: 'TCK-1042' }, environment_generation: GEN,
    });
    expect(body.idempotency_key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(JSON.stringify(body)).not.toContain(ALICE); // the handle is never sent to the Gateway, so it can never reach a digest
    expect(gw.execute).not.toHaveBeenCalled();
  });

  it('"check my refund": still waiting, then approved: it executes once and returns the receipt exactly as the Gateway gave it', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AWAITING_APPROVAL'));
    const wait = await say('check my refund');
    expect(wait.outcome).toBe('AWAITING_APPROVAL');
    expect(gw.execute).not.toHaveBeenCalled();

    gw.statusByKey.mockResolvedValueOnce(statusOf('AUTHORIZED'));
    gw.execute.mockResolvedValueOnce(executedWith());
    const done = await say('check my refund');
    expect(done.outcome).toBe('COMPLETED');
    expect(done.receipt).toEqual(RECEIPT);
    expect(gw.execute).toHaveBeenCalledTimes(1);
    expect(gw.execute.mock.calls[0]![0]).toBe('req-1');
    expect(rt.pendingRefundCount).toBe(0);
    expect((await say('check my refund')).reply).toMatch(/no record of that refund request/);
  });

  it('a rejected refund is reported and forgotten, and nothing is executed', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce({ status: 200, json: { request_id: 'req-1', decision: 'DENY', status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED', explanation: 'Not approved.', replay: true } });
    const r = await say('check my refund');
    expect(r.outcome).toBe('DENIED');
    expect(gw.execute).not.toHaveBeenCalled();
    expect(rt.pendingRefundCount).toBe(0);
  });

  it('a denial at the commit point is reported with its reason and forgotten', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AUTHORIZED'));
    gw.execute.mockResolvedValueOnce({ status: 200, json: { request_id: 'req-1', decision: 'DENY', status: 'DENIED', primary_reason_code: 'AGENT_NOT_ACTIVE', explanation: 'This request is not permitted at this time.', replay: false } });
    const r = await say('check my refund');
    expect(r.outcome).toBe('DENIED');
    expect(r.reply).toBe('This request is not permitted at this time.');
  });
});

describe('12.1 correlation and idempotency', () => {
  it('a refreshed session (a new reference each turn) still finds the pending refund, and the original key and body are reused for the retry', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(awaiting());
    await say('New refund £12.50 for TCK-1042');
    const original = gw.submit.mock.calls[0]![0];
    gw.statusByKey.mockResolvedValueOnce({ status: 404, json: { error: 'not_found' } }); // the first submission never landed
    gw.submit.mockResolvedValueOnce(awaiting());
    await say('check my refund');
    expect(gw.submit).toHaveBeenCalledTimes(2);
    expect(gw.submit.mock.calls[1]![0]).toEqual(original); // identical: same key, same parameters, same correlation id
    expect(gw.statusByKey.mock.calls[0]![0]).toBe(original.idempotency_key);
    expect(gw.submit.mock.calls[1]![1]).not.toBe(gw.submit.mock.calls[0]![1]); // but a fresh reference: authentication is never reused
  });

  it('the same refund asked for twice while pending resolves to the original instead of creating a replacement', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AWAITING_APPROVAL'));
    const again = await say('Refund £12.50 for TCK-1042');
    expect(again.reply).toMatch(/already have this refund request in progress/);
    expect(gw.submit).toHaveBeenCalledTimes(1);
    expect(rt.pendingRefundCount).toBe(1);
  });

  it('two different refunds for one requester stay distinct, each with its own key', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValueOnce(awaiting('req-1')).mockResolvedValueOnce(awaiting('req-2'));
    await say('New refund £12.50 for TCK-1042');
    await say('New refund £3.00 for TCK-1043');
    expect(rt.pendingRefundCount).toBe(2);
    expect(gw.submit.mock.calls[0]![0].idempotency_key).not.toBe(gw.submit.mock.calls[1]![0].idempotency_key);
  });

  it('"check my refund" with several pending asks the user to choose and does not guess or call the Gateway', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(awaiting('req-1')).mockResolvedValueOnce(awaiting('req-2'));
    await say('New refund £12.50 for TCK-1042');
    await say('New refund £3.00 for TCK-1043');
    const r = await say('check my refund');
    expect(r.outcome).toBe('NEEDS_SELECTION');
    expect(r.reply).toMatch(/Which one do you mean\? 1\. £12\.50 for TCK-1042; 2\. £3\.00 for TCK-1043/);
    expect(gw.statusByKey).not.toHaveBeenCalled();
    expect(gw.execute).not.toHaveBeenCalled();
  });

  it('the user can pick by number or by ticket, and only the chosen refund is touched', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValueOnce(awaiting('req-1')).mockResolvedValueOnce(awaiting('req-2'));
    await say('New refund £12.50 for TCK-1042');
    await say('New refund £3.00 for TCK-1043');
    const key2 = gw.submit.mock.calls[1]![0].idempotency_key;
    gw.statusByKey.mockResolvedValueOnce(statusOf('AWAITING_APPROVAL', 'req-2'));
    await say('check refund 2');
    expect(gw.statusByKey.mock.calls[0]![0]).toBe(key2);
    gw.statusByKey.mockResolvedValueOnce(statusOf('AWAITING_APPROVAL', 'req-1'));
    await say('check my refund for TCK-1042');
    expect(gw.statusByKey.mock.calls[1]![0]).toBe(gw.submit.mock.calls[0]![0].idempotency_key);
    expect(rt.pendingRefundCount).toBe(2);
    const none = await say('check refund 9');
    expect(none.outcome).toBe('NEEDS_SELECTION');
  });

  it('cross-account isolation: another requester never sees or resolves this requester\'s pending refund', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042', ALICE);
    const bob = await say('check my refund', BOB);
    expect(bob.reply).toMatch(/no record of that refund request/);
    expect(gw.statusByKey).not.toHaveBeenCalled();
    // Bob asking for the identical refund creates HIS OWN request with his own key: it is not resolved to Alice's.
    gw.submit.mockResolvedValueOnce(awaiting('req-bob'));
    await say('New refund £12.50 for TCK-1042', BOB);
    expect(gw.submit).toHaveBeenCalledTimes(2);
    expect(gw.submit.mock.calls[1]![0].idempotency_key).not.toBe(gw.submit.mock.calls[0]![0].idempotency_key);
    expect(rt.pendingRefundCount).toBe(2);
  });

  it('environment-generation separation: a pending refund from another generation is invisible and is never executed', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042', ALICE, GEN);
    const r = await say('check my refund', ALICE, GEN2);
    expect(r.reply).toMatch(/no record of that refund request/);
    expect(gw.statusByKey).not.toHaveBeenCalled();
    expect(gw.execute).not.toHaveBeenCalled();
    gw.submit.mockResolvedValueOnce(awaiting('req-new'));
    await say('New refund £12.50 for TCK-1042', ALICE, GEN2); // a new request in the new generation, with a new key
    expect(gw.submit.mock.calls[1]![0].environment_generation).toBe(GEN2);
    expect(gw.submit.mock.calls[1]![0].idempotency_key).not.toBe(gw.submit.mock.calls[0]![0].idempotency_key);
  });

  it('the read-intent pending store is scoped to the requester too: two requesters asking the same read do not share a key', async () => {
    const { gw, say } = setup();
    gw.submit.mockImplementation(() => transport());
    gw.statusByKey.mockImplementation(() => transport());
    await say('Answer ticket TCK-1042', ALICE);
    await say('Answer ticket TCK-1042', BOB);
    const keys = gw.submit.mock.calls.map((c) => c[0].idempotency_key);
    expect(new Set(keys).size).toBe(2);
  });
});

describe('12.1 reconciling timeouts (R31.17)', () => {
  it('a lost submission response: status by key first, then the original answer, with no duplicate submission', async () => {
    const { gw, say } = setup();
    gw.submit.mockImplementationOnce(transport);
    gw.statusByKey.mockResolvedValueOnce(statusOf('AWAITING_APPROVAL'));
    const r = await say('New refund £12.50 for TCK-1042');
    expect(gw.submit).toHaveBeenCalledTimes(1);
    expect(gw.statusByKey.mock.calls[0]![0]).toBe(gw.submit.mock.calls[0]![0].idempotency_key);
    expect(r.outcome).toBe('AWAITING_APPROVAL');
  });

  it('a lost /execute response: the agent asks for status by key, and never blindly executes again', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AUTHORIZED'));
    gw.execute.mockImplementationOnce(transport);
    gw.statusByKey.mockResolvedValueOnce(executedWith(null, true)); // it did commit
    gw.submit.mockResolvedValueOnce(executedWith(RECEIPT, true)); // the matching retry returns the receipt
    const r = await say('check my refund');
    expect(gw.execute).toHaveBeenCalledTimes(1); // not repeated
    expect(r.outcome).toBe('COMPLETED');
    expect(r.receipt).toEqual(RECEIPT);
    expect(gw.submit.mock.calls[1]![0]).toEqual(gw.submit.mock.calls[0]![0]); // the receipt came from the SAME key and body
  });

  it('a 504 outcome_unconfirmed from /execute is treated like a timeout: status first, no second execute, and still pending', async () => {
    const { gw, say, rt } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AUTHORIZED'));
    gw.execute.mockResolvedValueOnce({ status: 504, json: { error: 'outcome_unconfirmed' } });
    gw.statusByKey.mockImplementationOnce(transport);
    const r = await say('check my refund');
    expect(r.outcome).toBe('UNCONFIRMED');
    expect(gw.execute).toHaveBeenCalledTimes(1);
    expect(rt.pendingRefundCount).toBe(1); // kept, so a later check can resolve it
  });

  it('ACTION_IN_PROGRESS from /execute is reported as in progress, with no resubmission', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AUTHORIZED'));
    gw.execute.mockResolvedValueOnce({ status: 409, json: { error: 'ACTION_IN_PROGRESS' } });
    const r = await say('check my refund');
    expect(r.reply).toMatch(/being processed/);
    expect(gw.submit).toHaveBeenCalledTimes(1);
  });

  it('the receipt is never built by the agent: without one from the Gateway it says so', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    await say('New refund £12.50 for TCK-1042');
    gw.statusByKey.mockResolvedValueOnce(statusOf('AUTHORIZED'));
    gw.execute.mockResolvedValueOnce(executedWith(null));
    const r = await say('check my refund');
    expect(r.outcome).toBe('COMPLETED');
    expect(r.receipt).toBeUndefined();
    expect(r.reply).toMatch(/receipt is not available/);
  });

  it('never puts a reference or the handle in a result', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValue(awaiting());
    const r = await say('New refund £12.50 for TCK-1042');
    expect(JSON.stringify(r)).not.toMatch(/pgg_rsr_/);
    expect(JSON.stringify(r)).not.toContain(ALICE);
  });
});
