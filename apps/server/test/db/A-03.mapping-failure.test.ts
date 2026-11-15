import { afterEach, describe, expect, it } from 'vitest';
import { createFaultDb, type FaultPlan } from './faults';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
// A-03 (task 27.3, R34.13, design 5.4): when the System cannot determine whether an Idempotency Mapping exists for a submission's scoped key, because the mapping storage is unavailable or its
// state is uncertain, it rejects the submission as a Response-Only Result: no request, no evaluation, no effect, no provider call. The fault is injected into the real driver (faults.ts), so the
// code under test is unchanged.
const open: Harness[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});
async function withFault(plan: FaultPlan) {
  const h = await startHarness({ recheckMs: 50 }, {}, { makeDb: (url) => createFaultDb(url, plan, { max: 10 }) });
  open.push(h);
  return { h, k: refundKit(h) };
}
const counts = async (h: Harness, key: string) => ({
  requests: Number((await h.owner<{ n: string }>('select count(*) n from action_requests where idempotency_key = $1', [key]))[0]!.n),
  mappings: Number((await h.owner<{ n: string }>('select count(*) n from idempotency_mappings where idempotency_key = $1', [key]))[0]!.n),
  decisions: Number((await h.owner<{ n: string }>('select count(*) n from decisions d join action_requests r on r.id = d.request_id where r.idempotency_key = $1', [key]))[0]!.n),
});
describe('A-03: the mapping storage cannot be used', () => {
  it.each([
    ['the connection fails at the statement', '08006'],
    ['the storage is unavailable (the relation cannot be used)', '42P01'],
    ['the storage refuses the statement (permission)', '42501'],
    ['a serialization failure', '40001'],
  ])('%s: a Response-Only rejection, no request, no mapping, no decision, and it is recorded when audit storage is writable', async (_name, code) => {
    const { h } = await withFault({ kind: 'failStatement', when: /insert into idempotency_mappings/i, code });
    const ref = await h.ref();
    const body = h.body();
    const r = await h.post(body, { ref });
    expect(r.status).toBe(503);
    expect(r.json.error).toBe('mapping_storage_unavailable');
    expect(r.json.request_id).toBeUndefined();
    expect(r.text).not.toMatch(/stack|at .*\.ts|relation|permission denied/i); // no database detail in the answer
    expect(await counts(h, body.idempotency_key as string)).toEqual({ requests: 0, mappings: 0, decisions: 0 });
    // The rejection leaves evidence when the audit store is writable (R15.13); it names no request because none exists.
    const rejected = await h.owner<{ resource_id: string; payload_summary: { reason?: string } }>(`select resource_id, payload_summary from audit_events where action = 'REQUEST_REJECTED' and payload_summary->>'reason' like 'idempotency mapping storage%'`);
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    expect(rejected.every((e) => e.resource_id === '(not created)')).toBe(true);
  });
  it('the lookup of an existing mapping fails: the matching retry is rejected the same way, and the original request is untouched', async () => {
    const { h, k } = await withFault({ kind: 'failStatement', when: /select request_id, request_digest from idempotency_mappings/i, code: '08006', times: 1000 });
    const ref = await h.ref();
    const body = h.body();
    const first = await h.post(body, { ref });
    expect(first.status).toBe(200);
    const id = first.json.request_id as string;
    const status = (await k.requestOf(id))!.status;
    const retry = await h.post(body, { ref });
    expect(retry.status).toBe(503);
    expect(retry.json.error).toBe('mapping_storage_unavailable');
    expect(await counts(h, body.idempotency_key as string)).toEqual({ requests: 1, mappings: 1, decisions: 1 });
    expect((await k.requestOf(id))!.status).toBe(status);
  });
  it('the commit of the mapping is LOST on the way back: it is reconciled to the one request that committed (status only), and nothing is duplicated', async () => {
    const { h } = await withFault({ kind: 'dropResponseAfterCommit', when: /insert into idempotency_mappings/i });
    const ref = await h.ref();
    const body = h.body();
    const first = await h.post(body, { ref });
    expect(first.status).toBe(200); // the durable attempt row was found, so the committed state is reported
    expect(first.json.error).toBeUndefined();
    expect(await counts(h, body.idempotency_key as string)).toEqual({ requests: 1, mappings: 1, decisions: 1 });
    const retry = await h.post(body, { ref });
    expect(retry.json.request_id).toBe(first.json.request_id); // resolved to the original
    expect(await counts(h, body.idempotency_key as string)).toEqual({ requests: 1, mappings: 1, decisions: 1 });
  });
});
