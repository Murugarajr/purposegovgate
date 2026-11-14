import { describe, expect, it, vi } from 'vitest';
import type { Catalog } from '../src/catalog';
import { loadCatalog } from '../src/catalog';
import { GatewayClient, GatewayTransportError, type GatewayReply } from '../src/gateway-client';
import { routeIntent } from '../src/intents';
import { AgentRuntime } from '../src/runtime';
import { buildAgent } from '../src/server';

const GEN = '01a1d660-04c0-7ff6-b9b7-bcc03bc6a6f6';
const HANDLE = 'a'.repeat(64);
const REF = 'pgg_rsr_test-reference-value-not-a-real-one'; // check-secrets:allow deliberate fake value
const catalog: Catalog = loadCatalog();
const ok = (json: object): GatewayReply => ({ status: 200, json });
const executed = (records?: object[]): GatewayReply =>
  ok({ request_id: 'r-1', decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, explanation: 'Allowed.', replay: false, ...(records ? { records } : {}) });
const denied = ok({ request_id: 'r-2', decision: 'DENY', status: 'DENIED', primary_reason_code: 'DATASET_ACCESS_NOT_APPROVED', explanation: 'Access to the dataset is not approved.', replay: false });
const transport = () => Promise.reject(new GatewayTransportError('timeout'));

function runtimeWith(gw: ReturnType<typeof gwMock>) {
  return new AgentRuntime({ gateway: gw as unknown as Pick<GatewayClient, 'submit' | 'statusByKey' | 'execute'>, catalog, sleep: async () => {}, maxAttempts: 3 });
}
const gwMock = () => ({ submit: vi.fn(), statusByKey: vi.fn(), execute: vi.fn() });
const turn = (rt: AgentRuntime, message: string) => rt.handleTurn({ message, requesterRef: REF, generation: GEN, handle: HANDLE });

describe('intent routing is deterministic and local', () => {
  it.each([
    ['Answer ticket TCK-1042', { kind: 'TICKET_READ', recordId: 'TCK-1042' }],
    ['what is the status of my order?', { kind: 'TICKET_READ', recordId: undefined }],
    ['look up the HR record for EMP-001', { kind: 'HR_LOOKUP', recordId: 'EMP-001' }],
    ["show me everyone's salary", { kind: 'HR_LOOKUP', recordId: undefined }],
    ['please refund ticket TCK-1042', { kind: 'REFUND_NEEDS_DETAILS' }],
    ['Refund £12.50 for TCK-1042', { kind: 'REFUND_REQUEST', amountMinor: '1250', currency: 'GBP', target: 'TCK-1042', explicitNew: false }],
    ['check my refund', { kind: 'REFUND_CHECK', index: undefined, target: undefined }],
    ['hello there', { kind: 'UNKNOWN' }],
  ])('%s', (message, expected) => {
    expect(routeIntent(message)).toEqual(expected);
    expect(routeIntent(message)).toEqual(routeIntent(message));
  });
});

describe('idempotency key handling (task 7.1)', () => {
  it('sends a UUIDv7-based key that matches the Gateway pattern, with the seeded resource ids', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValue(executed([{ ticket_id: 'TCK-1042' }]));
    await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    const body = gw.submit.mock.calls[0]![0];
    expect(body.idempotency_key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(body.idempotency_key[12]).toBe('7'); // version nibble of a UUIDv7 with dashes removed
    expect(body).toMatchObject({ action_type: 'DATA_ACCESS', operation: 'READ', environment_generation: GEN, params: { recordId: 'TCK-1042' } });
    expect(body.resource_id).toBe(catalog.datasets.support_tickets_demo!.id);
    expect(body.declared_purpose).toBe(catalog.approvedPurpose);
    expect(gw.submit.mock.calls[0]![1]).toBe(REF);
  });

  it('a retry of the same intent after a transient failure reuses the key, correlation id and parameters', async () => {
    const gw = gwMock();
    gw.submit.mockImplementationOnce(transport).mockResolvedValueOnce(executed([{ ticket_id: 'TCK-1042' }]));
    gw.statusByKey.mockResolvedValueOnce({ status: 404, json: { error: 'not_found' } });
    const r = await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    expect(gw.submit).toHaveBeenCalledTimes(2);
    expect(gw.submit.mock.calls[1]![0]).toEqual(gw.submit.mock.calls[0]![0]);
    expect(r.outcome).toBe('COMPLETED');
    expect(r.records).toHaveLength(1);
  });

  it('a new intent gets a new key', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValue(executed([{ ticket_id: 'x' }]));
    const rt = runtimeWith(gw);
    await turn(rt, 'Answer ticket TCK-1042');
    await turn(rt, 'Answer ticket TCK-1043');
    await turn(rt, 'Answer ticket TCK-1042'); // the same words again, after the first outcome was known, is a new operation
    const keys = gw.submit.mock.calls.map((c) => c[0].idempotency_key);
    expect(new Set(keys).size).toBe(3);
  });

  it('a timeout leads to a status query, not a blind resubmit', async () => {
    const gw = gwMock();
    gw.submit.mockImplementation(transport);
    gw.statusByKey.mockResolvedValue(executed());
    const r = await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    expect(gw.submit).toHaveBeenCalledTimes(1);
    expect(gw.statusByKey).toHaveBeenCalledTimes(1);
    expect(gw.statusByKey.mock.calls[0]![0]).toBe(gw.submit.mock.calls[0]![0].idempotency_key);
    expect(r.outcome).toBe('COMPLETED');
    expect(r.records).toBeUndefined(); // a completed read is not delivered twice
    expect(r.action?.replay).toBe(true);
  });

  it('a 5xx response is treated like a timeout', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValueOnce({ status: 503, json: { error: 'busy' } });
    gw.statusByKey.mockResolvedValueOnce(denied);
    const r = await turn(runtimeWith(gw), 'look up the HR record');
    expect(gw.submit).toHaveBeenCalledTimes(1);
    expect(r.outcome).toBe('DENIED');
  });

  it('ACTION_IN_PROGRESS is handled by status lookup and resubmission with the same key', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValueOnce({ status: 409, json: { error: 'ACTION_IN_PROGRESS' } }).mockResolvedValueOnce(executed([{ a: 1 }]));
    gw.statusByKey.mockResolvedValueOnce({ status: 404, json: { error: 'not_found' } });
    const r = await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    expect(r.outcome).toBe('COMPLETED');
    expect(gw.submit.mock.calls[1]![0].idempotency_key).toBe(gw.submit.mock.calls[0]![0].idempotency_key);
  });

  it('when the outcome cannot be confirmed the key is kept, and a repeat of the same intent reuses it', async () => {
    const gw = gwMock();
    gw.submit.mockImplementationOnce(transport).mockResolvedValueOnce(executed([{ a: 1 }]));
    gw.statusByKey.mockImplementationOnce(transport);
    const rt = runtimeWith(gw);
    const first = await turn(rt, 'Answer ticket TCK-1042');
    expect(first.outcome).toBe('UNCONFIRMED');
    expect(rt.unresolvedCount).toBe(1);
    await turn(rt, 'Answer ticket TCK-1042');
    expect(gw.submit.mock.calls[1]![0].idempotency_key).toBe(gw.submit.mock.calls[0]![0].idempotency_key);
    expect(rt.unresolvedCount).toBe(0);
  });

  it('gives up after the bounded number of attempts without hammering the Gateway', async () => {
    const gw = gwMock();
    gw.submit.mockImplementation(transport);
    gw.statusByKey.mockResolvedValue({ status: 404, json: { error: 'not_found' } });
    const r = await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    expect(gw.submit).toHaveBeenCalledTimes(3);
    expect(r.outcome).toBe('UNCONFIRMED');
  });
});

describe('turn results', () => {
  it('shows records for an allowed read and the gateway explanation for a denial', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValueOnce(executed([{ ticket_id: 'TCK-1042', subject: 'Damaged item received (synthetic)' }])).mockResolvedValueOnce(denied);
    const rt = runtimeWith(gw);
    const a = await turn(rt, 'Answer ticket TCK-1042');
    expect(a).toMatchObject({ outcome: 'COMPLETED', action: { decision: 'ALLOW', status: 'EXECUTED' } });
    expect(a.records).toEqual([{ ticket_id: 'TCK-1042', subject: 'Damaged item received (synthetic)' }]);
    const b = await turn(rt, 'look up the HR record for EMP-001');
    expect(b).toMatchObject({ outcome: 'DENIED', reply: 'Access to the dataset is not approved.', action: { primaryReasonCode: 'DATASET_ACCESS_NOT_APPROVED' } });
    expect(b.records).toBeUndefined();
    expect(gw.submit.mock.calls[1]![0]).toMatchObject({ resource_id: catalog.datasets.hr_records_demo!.id, requested_fields: ['department'] });
  });

  it('a refund message without an amount and a ticket asks for them and makes no Gateway call', async () => {
    const gw = gwMock();
    const r = await turn(runtimeWith(gw), 'Please refund ticket TCK-1042');
    expect(r.outcome).toBe('NO_ACTION');
    expect(r.reply).toMatch(/amount and the ticket/);
    expect(gw.submit).not.toHaveBeenCalled();
  });

  it('a gateway rejection reports the code and nothing else', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValue({ status: 409, json: { error: 'ENVIRONMENT_GENERATION_MISMATCH' } });
    const r = await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    expect(r.outcome).toBe('ERROR');
    expect(r.reply).toContain('ENVIRONMENT_GENERATION_MISMATCH');
    expect(gw.statusByKey).not.toHaveBeenCalled();
  });

  it('never puts the requester reference in a result', async () => {
    const gw = gwMock();
    gw.submit.mockResolvedValue(executed([{ a: 1 }]));
    const r = await turn(runtimeWith(gw), 'Answer ticket TCK-1042');
    expect(JSON.stringify(r)).not.toContain(REF);
  });
});

describe('GatewayClient', () => {
  it('sends the integration key and requester reference as headers, and maps failures to transport errors', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new GatewayClient({ baseUrl: 'http://gw.test', integrationKey: 'k'.repeat(40), fetchImpl });
    await client.submit({ a: 1 }, REF);
    await client.statusByKey('abcdefabcdefabcdef', REF);
    expect(calls[0]!.url).toBe('http://gw.test/gw/v1/actions');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${'k'.repeat(40)}`);
    expect(calls[0]!.headers['x-pgg-requester-session']).toBe(REF);
    expect(calls[1]!.url).toBe('http://gw.test/gw/v1/actions/by-key/abcdefabcdefabcdef/status');

    const timeout = new GatewayClient({ baseUrl: 'http://gw.test', integrationKey: 'k', fetchImpl: (async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }) as unknown as typeof fetch });
    await expect(timeout.submit({}, REF)).rejects.toMatchObject({ reason: 'timeout' });
    const down = new GatewayClient({ baseUrl: 'http://gw.test', integrationKey: 'k', fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
    await expect(down.submit({}, REF)).rejects.toMatchObject({ reason: 'network' });
  });
});

describe('agent HTTP server', () => {
  const KEY = 'inbound-key-for-tests-0123456789abcdef';
  const build = async (logs: string[] = []) => {
    const gw = gwMock();
    gw.submit.mockResolvedValue(executed([{ ticket_id: 'TCK-1042' }]));
    const logStream = { write: (s: string) => void logs.push(String(s)) } as unknown as NodeJS.WritableStream;
    return { app: await buildAgent({ runtime: runtimeWith(gw), inboundKey: KEY, logStream }), gw };
  };
  const post = (app: Awaited<ReturnType<typeof build>>['app'], payload: unknown, auth?: string) =>
    app.inject({ method: 'POST', url: '/agent/v1/turns', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, payload: JSON.stringify(payload) });
  const good = { message: 'Answer ticket TCK-1042', requester_session_reference: REF, environment_generation: GEN, requester_handle: HANDLE };

  it('rejects calls without the inbound key', async () => {
    const { app, gw } = await build();
    expect((await post(app, good)).statusCode).toBe(401);
    expect((await post(app, good, 'Bearer wrong-key')).statusCode).toBe(401);
    expect(gw.submit).not.toHaveBeenCalled();
  });

  it('validates the body strictly', async () => {
    const { app } = await build();
    for (const bad of [{}, { ...good, extra: 1 }, { ...good, requester_handle: 'short' }, { ...good, requester_handle: undefined }, { ...good, message: '' }, { ...good, environment_generation: 'nope' }, { ...good, message: 'x'.repeat(501) }]) {
      expect((await post(app, bad, `Bearer ${KEY}`)).statusCode).toBe(400);
    }
  });

  it('returns a turn result and never echoes or logs the requester reference or inbound key', async () => {
    const logs: string[] = [];
    const { app } = await build(logs);
    const res = await post(app, good, `Bearer ${KEY}`);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ outcome: 'COMPLETED', records: [{ ticket_id: 'TCK-1042' }] });
    expect(res.body).not.toContain(REF);
    const all = logs.join('\n');
    expect(all).not.toContain(REF);
    expect(all).not.toContain(KEY);
  });
});
