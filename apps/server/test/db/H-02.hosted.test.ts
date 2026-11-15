import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';
import { hostedKit, TICKET } from './hosted-kit';
import { DRAFT_TEXT, scriptedProvider, type ScriptedProvider } from './model-fakes';
import { refundKit } from './refund-kit';
// H-02 (hosted cases), task 18.1: the original call of a hosted drafting request, matching retries, and the places output must NOT appear.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let hk: ReturnType<typeof hostedKit>;
let model: ScriptedProvider;
beforeAll(async () => {
  model = scriptedProvider();
  h = await startHarness({ model });
  k = refundKit(h);
  hk = hostedKit(h, k);
});
afterAll(async () => h.close());
describe('the original call of a hosted draft (R32.1, R32.6, design 6.1)', () => {
  it('reserves, makes ONE provider call, records the result, releases once, and returns the output in that same call, with no-store', async () => {
    const before = model.calls;
    const d = await hk.draft();
    expect(d.res.status).toBe(200);
    expect(d.res.json).toMatchObject({ decision: 'ALLOW', status: 'EXECUTED', release: 'RELEASED', hosted_state: 'released', primary_reason_code: null });
    expect(d.res.json.output).toEqual({ text: DRAFT_TEXT, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(d.res.headers['cache-control']).toContain('no-store');
    expect(model.calls - before).toBe(1);
    expect(await hk.request(d.requestId)).toMatchObject({ status: 'EXECUTED', action_class: 'HOSTED' });
    // The durable attempt history: one dispatch row, one SUCCEEDED row that references it.
    const a = await hk.attempts(d.requestId);
    expect(a.map((x) => x.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']);
    expect(a.find((x) => x.outcome === 'SUCCEEDED')!.dispatch_attempt_id).toBe(a.find((x) => x.outcome === 'DISPATCHED')!.attempt_id);
    // Evidence order: reservation before result before release.
    const acts = await hk.actions(d.requestId);
    expect(acts.indexOf('DISPATCH_RESERVED')).toBeLessThan(acts.indexOf('HOSTED_RESULT_RECORDED'));
    expect(acts.indexOf('HOSTED_RESULT_RECORDED')).toBeLessThan(acts.indexOf('OUTPUT_RELEASE_ATTEMPT'));
    expect(acts).toContain('EXECUTION_INTENT');
    expect((await hk.reevals(d.requestId)).map((r) => r.decision)).toEqual(['ALLOW']);
  });
  it('the action class comes from the server registry: the draft tool is HOSTED whatever the caller says, and unknown body fields are refused', async () => {
    const d = await hk.draft();
    expect((await hk.request(d.requestId)).action_class).toBe('HOSTED');
    for (const extra of [{ action_class: 'LOCAL_WRITE' }, { handler: 'PUBLISH_MESSAGE' }, { model: 'other-model' }, { base_url: 'http://127.0.0.1:1' }]) {
      const before = model.calls;
      const r = await h.post({ ...hk.draftBody({ idempotency_key: k.newKey() }), ...extra }, { ref: await h.ref() });
      expect(r.status, JSON.stringify(extra)).toBe(400);
      expect(model.calls).toBe(before);
    }
    // Local tools stay LOCAL_WRITE: the refund request is classified by the registry too.
    const refund = await k.submit();
    expect((await hk.request(refund.requestId)).action_class).toBe('LOCAL_WRITE');
  });
  it('sends the provider only the fixed instructions and the typed ticket fields: no email, requester, handle, session reference, credential or governance record (D2)', async () => {
    const d = await hk.draft({ params: { instructions: 'Keep it short' } });
    const sent = model.received.at(-1)!;
    expect(sent.map((m) => m.role)).toEqual(['system', 'user']);
    const text = JSON.stringify(sent);
    for (const forbidden of ['alex.synthetic', 'customer_email', 'demo-requester', 'requester', d.ref, d.requestId, h.secrets.integrationKey, h.secrets.handleSecret, 'PROHIBITED-MARKER', 'RESTRICTED-MARKER', 'audit', 'policy']) {
      expect(text.toLowerCase(), forbidden).not.toContain(forbidden.toLowerCase());
    }
    const user = JSON.parse(sent[1]!.content);
    expect(user).toEqual({ ticket: { id: TICKET.ticket_id, subject: TICKET.ticket_subject, summary: TICKET.ticket_summary }, drafting_instructions: 'Keep it short' });
  });
  it('invalid drafting parameters are refused before anything is stored or reserved, naming fields only', async () => {
    const reqs = await k.count('select count(*) n from action_requests');
    const calls = model.calls;
    const bad = await hk.draft({ params: { ticket_summary: '', extra: 'SECRET-LOOKING-VALUE', instructions: 'x'.repeat(201) } });
    expect(bad.res.status).toBe(400);
    expect(bad.res.json.details.map((x: any) => x.field).sort()).toEqual(['params.extra', 'params.instructions', 'params.ticket_summary']);
    expect(bad.res.text).not.toContain('SECRET-LOOKING-VALUE');
    expect(await k.count('select count(*) n from action_requests')).toBe(reqs);
    expect(model.calls).toBe(calls);
  });
  it('R15.7: the audit summary is structured metadata only, and no output text, prompt text or provider body is in any audit event, decision or log', async () => {
    const d = await hk.draft({ params: { instructions: 'UNIQUE-INSTRUCTION-MARKER-77' } });
    const events = await h.owner<{ action: string; payload_summary: any; findings: any }>('select action, payload_summary, findings from audit_events where request_id = $1', [d.requestId]);
    const result = events.find((e) => e.action === 'HOSTED_RESULT_RECORDED')!;
    expect(result.payload_summary).toMatchObject({ operation: 'DRAFT_REPLY', outcome_class: 'COMPLETED', output_length: DRAFT_TEXT.length, output_sha256: expect.stringMatching(/^[0-9a-f]{64}$/), draft_check: { phrase_list_version: 'demo-phrases-v1', length_ok: true, phrase_match_count: 0, failing: false } });
    const all = JSON.stringify(events) + JSON.stringify(await h.owner('select findings, applicable_rule_set from decisions where request_id = $1', [d.requestId]));
    expect(all).not.toContain(DRAFT_TEXT);
    expect(all).not.toContain('UNIQUE-INSTRUCTION-MARKER-77');
    expect(all).not.toContain(TICKET.ticket_summary);
    expect(h.logs.join('')).not.toContain(DRAFT_TEXT);
    const reserved = events.find((e) => e.action === 'DISPATCH_RESERVED')!.payload_summary;
    expect(reserved).toMatchObject({ operation: 'HOSTED_MODEL', prompt_template_version: 'draft-v1', model_timeout_ms: 30000 });
  });
  it('a matching retry returns STATUS ONLY: no second call, no output, no receipt; a status lookup by id and by key never carries output either (R34.12, R32.14)', async () => {
    const d = await hk.draft();
    const calls = model.calls;
    const retry = await h.post(d.body, { ref: await h.ref() });
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ request_id: d.requestId, status: 'EXECUTED', hosted_state: 'released', replay: true });
    expect(retry.json.output).toBeUndefined();
    expect(retry.json.receipt).toBeUndefined();
    expect(retry.text).not.toContain(DRAFT_TEXT);
    const byId = await k.lookup('id', d.requestId, await h.ref());
    const byKey = await k.lookup('key', d.key, await h.ref());
    for (const l of [byId, byKey]) {
      expect(l.status).toBe(200);
      expect(l.json).toMatchObject({ request_id: d.requestId, hosted_state: 'released' });
      expect(l.text).not.toContain(DRAFT_TEXT);
    }
    const exec = await k.execute(d.requestId, await h.ref());
    expect(exec.text).not.toContain(DRAFT_TEXT);
    expect(model.calls).toBe(calls);
    expect(await hk.attempts(d.requestId)).toHaveLength(2);
  });
  it('the demo ticket id is the identity of the draft request only through its Material Parameters: a different ticket is a different request with a different digest', async () => {
    const a = await hk.draft({ key: k.newKey() });
    const b = await hk.draft({ key: k.newKey(), params: { ticket_id: 'TCK-1043' } });
    const digests = await h.owner<{ id: string; request_digest: Buffer }>('select id, request_digest from action_requests where id = any($1::uuid[])', [[a.requestId, b.requestId]]);
    expect(Buffer.compare(digests[0]!.request_digest, digests[1]!.request_digest)).not.toBe(0);
    // Same key, changed ticket: a conflict, never a second dispatch (R34.5).
    const calls = model.calls;
    const conflict = await h.post(hk.draftBody({ idempotency_key: a.key }, { ticket_id: 'TCK-1099' }), { ref: await h.ref() });
    expect(conflict.json.error).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(model.calls).toBe(calls);
    expect(IDS.draftTool).toBeTruthy();
  });
  it('the evidence bundle carries hosted metadata only: attempts, output length and digest, draft check; never the output text, the ticket text or a provider body (R19.7)', async () => {
    const d = await hk.draft({ params: { instructions: 'BUNDLE-INSTRUCTION-MARKER' } });
    const res = await k.api('demo-auditor', 'POST', `/api/v1/requests/${d.requestId}/export`, {});
    expect(res.status).toBe(200);
    const hosted = res.json.hosted_operation;
    expect(hosted.attempts.map((a: any) => a.outcome).sort()).toEqual(['DISPATCHED', 'SUCCEEDED']);
    expect(hosted.output).toMatchObject({ stored: true, length: DRAFT_TEXT.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(hosted.draft_check).toMatchObject({ length_ok: true, failing: false, phrase_list_version: 'demo-phrases-v1', template_version: 'draft-v1' });
    expect(res.text).not.toContain(DRAFT_TEXT);
    // The request's own parameters (INTERNAL, synthetic) are shown to authorized users like any other known parameter (R19.4); the OUTPUT never is.
    expect(res.json.request.parameters.map((p: any) => p.field).sort()).toEqual(['instructions', 'ticket_id', 'ticket_subject', 'ticket_summary']);
    expect(res.json.outcome.state).toBe('COMPLETED');
  });
});
