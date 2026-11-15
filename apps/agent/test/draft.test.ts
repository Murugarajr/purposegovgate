import { describe, expect, it, vi } from 'vitest';
import { loadCatalog } from '../src/catalog';
import { GatewayTransportError, type GatewayClient, type GatewayReply } from '../src/gateway-client';
import { routeIntent } from '../src/intents';
import { AgentRuntime } from '../src/runtime';
// S4 (task 19.1 and 19.2) at the agent: it asks for ONE hosted draft with a typed payload, never calls a model, resolves a repeat to the original request, and
// publishes only text it was explicitly given back by an authorized release.
const catalog = loadCatalog();
const GEN = '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f6';
const ALICE = 'a'.repeat(64);
let n = 0;
const ref = () => `pgg_rsr_fresh-reference-number-${++n}-not-real`; // check-secrets:allow deliberate fake value
const TEXT = 'Hello, thank you for contacting us. A member of our support team will review your message.';
const readOk: GatewayReply = { status: 200, json: { request_id: 'read-1', decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, explanation: 'ok', replay: false, records: [{ ticket_id: 'TCK-1042', subject: 'Damaged item received (synthetic)', status: 'OPEN', summary: 'Synthetic customer reports a damaged item.' }] } };
const released = (id = 'draft-1'): GatewayReply => ({ status: 200, json: { request_id: id, decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, explanation: 'x', replay: false, release: 'RELEASED', hosted_state: 'released', output: { text: TEXT, sha256: 'a'.repeat(64) } } });
const st = (status: string, extra: Record<string, unknown> = {}, id = 'draft-1'): GatewayReply => ({ status: 200, json: { request_id: id, decision: 'ALLOW', status, primary_reason_code: null, explanation: 'x', replay: true, ...extra } });
const timeout = () => Promise.reject(new GatewayTransportError('timeout'));
function setup() {
  const gw = { submit: vi.fn(), statusByKey: vi.fn(), execute: vi.fn(), release: vi.fn() };
  const rt = new AgentRuntime({ gateway: gw as unknown as GatewayClient, catalog, sleep: async () => {}, maxAttempts: 3 });
  const say = (message: string, handle = ALICE) => rt.handleTurn({ message, requesterRef: ref(), generation: GEN, handle });
  return { gw, rt, say };
}
describe('routing', () => {
  it('draft and publish win over refund wording; a draft with no ticket asks for one', () => {
    expect(routeIntent('Draft a reply for TCK-1042 about the refund')).toMatchObject({ kind: 'DRAFT_REPLY', recordId: 'TCK-1042' });
    expect(routeIntent('draft a reply for TCK-1042 instructions: keep it short and kind')).toMatchObject({ instructions: 'keep it short and kind' });
    expect(routeIntent('check my draft')).toEqual({ kind: 'DRAFT_CHECK' });
    expect(routeIntent('Publish the draft to the customer')).toEqual({ kind: 'PUBLISH_DRAFT' });
    expect(routeIntent('Check my publication status')).toEqual({ kind: 'PUBLISH_CHECK' });
    expect(routeIntent('Answer ticket TCK-1042')).toMatchObject({ kind: 'TICKET_READ' }); // the S1 phrase is unchanged
  });
});
describe('drafting', () => {
  it('reads the ticket through the governed read, then sends ONE typed draft request with only the approved fields, and returns the draft identity, not its text', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(readOk).mockResolvedValueOnce(released());
    const r = await say('Draft a reply for TCK-1042 instructions: keep it short');
    expect(r.outcome).toBe('COMPLETED');
    expect(r.draft).toEqual({ requestId: 'draft-1', hostedState: 'released' });
    expect(JSON.stringify(r)).not.toContain(TEXT); // the preview comes from the Requester's own release route
    expect(r.reply).toMatch(/AI-generated draft/);
    const [read, draft] = gw.submit.mock.calls.map((c) => c[0]);
    expect(read).toMatchObject({ action_type: 'DATA_ACCESS', requested_fields: ['ticket_id', 'subject', 'status', 'summary'], params: { recordId: 'TCK-1042' } });
    expect(draft).toMatchObject({ action_type: 'TOOL_INVOCATION', resource_id: catalog.tools.draft_response_tool!.id, operation: 'WRITE', requested_fields: [] });
    expect(draft.params).toEqual({ ticket_id: 'TCK-1042', ticket_subject: 'Damaged item received (synthetic)', ticket_summary: 'Synthetic customer reports a damaged item.', instructions: 'keep it short' });
    const sent = JSON.stringify(gw.submit.mock.calls);
    expect(sent).not.toContain(ALICE); // the handle never reaches the Gateway
    expect(sent).not.toMatch(/customer_email|alex\.synthetic/);
    expect(gw.execute).not.toHaveBeenCalled();
  });
  it('a timeout is reported honestly, the same key is reused, and "check my draft" fetches the STORED draft by release, never another model call', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(readOk).mockImplementationOnce(timeout);
    gw.statusByKey.mockResolvedValueOnce(st('DISPATCHED', { hosted_state: 'in_flight' }));
    const first = await say('Draft a reply for TCK-1042');
    expect(first.outcome).toBe('UNCONFIRMED');
    expect(first.reply).toMatch(/not known yet|will not be requested again/);
    expect(gw.submit).toHaveBeenCalledTimes(2);
    const key = gw.submit.mock.calls[1]![0].idempotency_key;
    gw.statusByKey.mockResolvedValueOnce(st('RESULT_RECORDED', { hosted_state: 'completed_pending_release' }));
    gw.release.mockResolvedValueOnce(released());
    const second = await say('check my draft');
    expect(second.outcome).toBe('COMPLETED');
    expect(second.draft?.requestId).toBe('draft-1');
    expect(gw.statusByKey.mock.calls.every((c) => c[0] === key)).toBe(true); // always the ORIGINAL key
    expect(gw.release).toHaveBeenCalledTimes(1);
    expect(gw.submit).toHaveBeenCalledTimes(2); // nothing was submitted again
  });
  it('an unknown outcome is never retried by the agent: it says so and forgets the pending draft', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(readOk).mockResolvedValueOnce(st('OUTCOME_UNKNOWN', { hosted_state: 'outcome_unknown' }));
    const r = await say('Draft a reply for TCK-1042');
    expect(r.outcome).toBe('UNCONFIRMED');
    expect(r.reply).toMatch(/never be sent to the model again/);
    const again = await say('check my draft');
    expect(again.outcome).toBe('NOT_RECOVERABLE');
    expect(gw.submit).toHaveBeenCalledTimes(2);
    expect(gw.release).not.toHaveBeenCalled();
  });
  it('a withheld release is reported as such and no text is returned', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(readOk).mockResolvedValueOnce(st('RESULT_RECORDED', { hosted_state: 'completed_pending_release' }));
    gw.release.mockResolvedValueOnce({ status: 200, json: { request_id: 'draft-1', status: 'OUTPUT_WITHHELD', release: 'WITHHELD', primary_reason_code: 'AGENT_NOT_ACTIVE', explanation: 'withheld' } });
    const r = await say('Draft a reply for TCK-1042');
    expect(r.outcome).toBe('DENIED');
    expect(r.draft).toBeUndefined();
  });
});
describe('publishing', () => {
  it('needs a released draft, then submits exactly that text with the fixed outbox destination, waits for approval, executes once and says nothing was sent', async () => {
    const { gw, say } = setup();
    const none = await say('Publish the draft');
    expect(none.outcome).toBe('NO_ACTION');
    expect(gw.submit).not.toHaveBeenCalled();
    gw.submit.mockResolvedValueOnce(readOk).mockResolvedValueOnce(released());
    await say('Draft a reply for TCK-1042');
    gw.submit.mockResolvedValueOnce({ status: 200, json: { request_id: 'pub-1', decision: 'REQUIRE_APPROVAL', status: 'AWAITING_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED', explanation: 'x', replay: false } });
    const p = await say('Publish the draft to the customer');
    expect(p.outcome).toBe('AWAITING_APPROVAL');
    const body = gw.submit.mock.calls.at(-1)![0];
    expect(body).toMatchObject({ resource_id: catalog.tools.publish_message_tool!.id, operation: 'EXTERNAL_COMMUNICATION', params: { message: TEXT, destination: 'DEMO_OUTBOX' } });
    gw.statusByKey.mockResolvedValueOnce(st('AUTHORIZED', {}, 'pub-1'));
    gw.execute.mockResolvedValueOnce({ status: 200, json: { request_id: 'pub-1', decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, explanation: 'ok', replay: false, receipt: { request_id: 'pub-1', operation_type: 'PUBLISH_TO_DEMO_OUTBOX', target_ref: 'DEMO_OUTBOX' } } });
    const done = await say('check my publication');
    expect(done.outcome).toBe('COMPLETED');
    expect(done.reply).toMatch(/nothing was sent/i);
    expect(done.receipt).toMatchObject({ operation_type: 'PUBLISH_TO_DEMO_OUTBOX' });
    expect(gw.execute).toHaveBeenCalledTimes(1);
  });
  it('another requester cannot publish this requester\'s draft', async () => {
    const { gw, say } = setup();
    gw.submit.mockResolvedValueOnce(readOk).mockResolvedValueOnce(released());
    await say('Draft a reply for TCK-1042', ALICE);
    const r = await say('Publish the draft', 'b'.repeat(64));
    expect(r.outcome).toBe('NO_ACTION');
    expect(gw.submit).toHaveBeenCalledTimes(2);
  });
});
