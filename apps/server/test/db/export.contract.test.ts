import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTECTED_MARKERS, startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';

const ORIGIN = 'http://localhost:4000';
let h: Harness;
let k: ReturnType<typeof refundKit>;
beforeAll(async () => {
  h = await startHarness();
  k = refundKit(h);
});
afterAll(async () => h.close());

async function exportAs(who: string, requestId: string, opts: { csrf?: boolean } = {}) {
  const { cookie, csrf } = await k.login(who);
  const res = await h.app.inject({
    method: 'POST', url: `/api/v1/requests/${requestId}/export`,
    headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, ...(opts.csrf === false ? {} : { 'x-csrf-token': csrf }) }, payload: '{}',
  });
  let json: any = null;
  try { json = JSON.parse(res.body); } catch { /* not JSON */ }
  return { status: res.statusCode, json, text: res.body, headers: res.headers };
}
async function fullRefund() {
  const a = await k.authorized();
  await k.execute(a.requestId, a.ref);
  return a;
}

describe('12.2 the per-request evidence export', () => {
  it('Auditor and Administrator get a versioned, labeled, redacted bundle with every required section', async () => {
    const a = await fullRefund();
    for (const who of ['demo-auditor', 'demo-admin']) {
      const r = await exportAs(who, a.requestId);
      expect(r.status, who).toBe(200);
      expect(r.headers['cache-control']).toContain('no-store');
      expect(r.headers['content-disposition']).toContain('evidence-bundle.json');
      const b = r.json;
      expect(b.schema_version).toBe('evidence-bundle/1');
      expect(b.label).toMatch(/Synthetic internal governance evidence record/);
      expect(b.label).toMatch(/not a legal or compliance certification/);
      expect(b.request).toMatchObject({ id: a.requestId, status: 'EXECUTED', action_class: 'LOCAL_WRITE', requester: 'Demo Support Requester (synthetic)' });
      expect(b.request.parameters).toContainEqual({ field: 'amount_minor', value: '1250', classification: 'INTERNAL' });
      expect(b.digest.request_digest).toMatch(/^[0-9a-f]{64}$/);
      expect(b.digest.digest_key_id).toBe('dk-1');
      expect(b.digest.note).toMatch(/cannot be recomputed from the redacted content/);
      expect(b.policy_version).toBe('1.0.0');
      expect(b.initial_decision).toMatchObject({ kind: 'INITIAL', decision: 'REQUIRE_APPROVAL', primary_reason_code: 'HUMAN_APPROVAL_REQUIRED' });
      expect(b.initial_decision.findings.length).toBeGreaterThan(0);
      expect(b.re_evaluation_records).toHaveLength(1);
      expect(b.re_evaluation_records[0]).toMatchObject({ kind: 'REEVAL_COMMIT', decision: 'ALLOW' });
      expect(b.approval.task).toMatchObject({ required_role: 'BUSINESS_OWNER', status: 'APPROVED' });
      expect(b.approval.approval).toMatchObject({ status: 'CONSUMED', approver: 'Demo Business Owner (synthetic)', approver_role: 'BUSINESS_OWNER' });
      expect(b.tool_calls).toHaveLength(1);
      expect(b.tool_calls[0].details).toMatchObject({ tool: 'refund_request_tool', result_status: 'COMMITTED' });
      expect(b.outcome).toMatchObject({ state: 'COMPLETED', status: 'EXECUTED' });
      expect(b.outcome.receipt).toMatchObject({ operation_type: 'REFUND_REQUEST', target_ref: 'TCK-1042' });
      const seqs = (b.audit_events as { seq: string }[]).map((e) => Number(e.seq));
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
      expect((b.audit_events as { action: string }[]).map((e) => e.action)).toEqual(expect.arrayContaining(['ACTION_REQUESTED', 'POLICY_EVALUATED', 'APPROVAL_DECIDED', 'EXECUTION_COMMITTED']));
    }
  });

  it('is redacted: no key, no credential, no session reference, no protected value, no free-text comment', async () => {
    const a = await k.submit();
    await k.decide(a.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: a.digest, comment: 'FREE-TEXT-COMMENT-9931' });
    await k.execute(a.requestId, a.ref);
    const r = await exportAs('demo-auditor', a.requestId);
    expect(r.status).toBe(200);
    for (const secret of [h.secrets.digestKey, h.secrets.integrationKey, h.secrets.agentInboundKey, h.secrets.sessionSecret, h.secrets.handleSecret, a.ref, ...Object.values(h.secrets.passwords), 'FREE-TEXT-COMMENT-9931', ...PROTECTED_MARKERS]) {
      expect(r.text.includes(secret), `export contains ${secret.slice(0, 10)}…`).toBe(false);
    }
    expect(r.text).not.toMatch(/pgg_rsr_|password_hash|argon2/);
    expect(r.json.approval.approval.comment_recorded).toBe(true);
  });

  it('a parameter that cannot be displayed appears only as its classification', async () => {
    const a = await k.submit({ params: { odd_field: 'ODD-VALUE-5521' } });
    const r = await exportAs('demo-admin', a.requestId);
    expect(r.json.request.parameters).toContainEqual({ field: 'odd_field', classification: 'NOT_DISPLAYABLE' });
    expect(r.text).not.toContain('ODD-VALUE-5521');
  });

  it('unknown or missing outcomes are marked explicitly, never omitted (R19.7)', async () => {
    const waiting = await k.submit();
    expect((await exportAs('demo-auditor', waiting.requestId)).json.outcome).toMatchObject({ state: 'NOT_EXECUTED', status: 'AWAITING_APPROVAL', receipt: null });
    const done = await fullRefund();
    expect((await exportAs('demo-auditor', done.requestId)).json.outcome).toMatchObject({ state: 'COMPLETED' });
    // An EXECUTED write whose receipt is missing is flagged, not silently shown as complete. The append-only trigger is bypassed
    // only inside this test helper, to create the damaged state.
    await k.govern(`delete from operation_receipts where request_id = '${done.requestId}'`);
    expect((await exportAs('demo-auditor', done.requestId)).json.outcome).toMatchObject({ state: 'NOT_RECORDED', status: 'EXECUTED', receipt: null });
    const unknown = await k.submit();
    await k.govern(`update action_requests set status = 'OUTCOME_UNKNOWN' where id = '${unknown.requestId}'`);
    expect((await exportAs('demo-auditor', unknown.requestId)).json.outcome).toMatchObject({ state: 'UNKNOWN', status: 'OUTCOME_UNKNOWN' });
    const inflight = await k.submit();
    await k.govern(`update action_requests set status = 'DISPATCHED' where id = '${inflight.requestId}'`);
    expect((await exportAs('demo-auditor', inflight.requestId)).json.outcome).toMatchObject({ state: 'IN_FLIGHT', status: 'DISPATCHED' });
  });

  it('other roles are rejected and the rejection is audited; a bad CSRF token or an unknown id gives nothing', async () => {
    const a = await fullRefund();
    for (const who of ['demo-requester', 'demo-reviewer', 'demo-business-owner', 'demo-data-owner']) {
      const r = await exportAs(who, a.requestId);
      expect(r.status, who).toBe(403);
      expect(r.text, who).not.toContain('evidence-bundle');
    }
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EVIDENCE_EXPORT_REJECTED'`, [a.requestId])).toBe(4);
    expect((await exportAs('demo-auditor', a.requestId, { csrf: false })).status).toBe(403);
    expect((await exportAs('demo-auditor', '00000000-0000-4000-8000-0000000000bb')).status).toBe(404);
    expect((await h.app.inject({ method: 'POST', url: `/api/v1/requests/${a.requestId}/export`, headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: '{}' })).statusCode).toBe(401);
  });

  it('every successful export is recorded as an Audit Event naming the exporter, and an audit failure returns no bundle', async () => {
    const a = await fullRefund();
    const before = await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EVIDENCE_EXPORTED'`, [a.requestId]);
    expect((await exportAs('demo-auditor', a.requestId)).status).toBe(200);
    expect(await k.count(`select count(*) n from audit_events where request_id = $1 and action = 'EVIDENCE_EXPORTED'`, [a.requestId])).toBe(before + 1);
    const ev = await k.one<{ actor_id: string; payload_summary: Record<string, unknown> }>(`select actor_id, payload_summary from audit_events where request_id = $1 and action = 'EVIDENCE_EXPORTED' order by seq desc limit 1`, [a.requestId]);
    const auditor = await k.one<{ id: string }>(`select id from accounts where username = 'demo-auditor'`);
    expect(ev!.actor_id).toBe(auditor!.id);

    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let r;
    try {
      r = await exportAs('demo-auditor', a.requestId);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(r.status).toBe(503);
    expect(r.text).not.toContain('evidence-bundle');
    expect(r.text).not.toContain('TCK-1042');
  });

  it('is never written to a public or static path', async () => {
    const a = await fullRefund();
    await exportAs('demo-auditor', a.requestId);
    const { readdirSync, existsSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const roots = [fileURLToPath(new URL('../../../web/dist', import.meta.url)), fileURLToPath(new URL('../../../../exports', import.meta.url))];
    for (const dir of roots) if (existsSync(dir)) expect(JSON.stringify(readdirSync(dir, { recursive: true }))).not.toMatch(/evidence-bundle/);
  });
});
