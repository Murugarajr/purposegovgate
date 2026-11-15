import { uuidv7 } from '@pgg/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeterministicOperationError } from '../../src/db/errors';
import { IDS, auditActions, expectNoProtectedData, startHarness, type Harness } from './harness';

let h: Harness;
let ref: string;
beforeAll(async () => {
  h = await startHarness();
  ref = await h.ref();
});
afterAll(async () => h.close());

const newKey = () => uuidv7().replaceAll('-', '');
const count = async (sqlText: string, params: unknown[] = []) => Number((await h.owner<{ n: string }>(sqlText, params))[0]!.n);

describe('integration flows: allowed read and denials', () => {
  it('allowed ticket read returns only permitted fields, with audit evidence written before and after the read', async () => {
    const r = await h.post(h.body({ params: { recordId: 'TCK-1042' } }), { ref });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ decision: 'ALLOW', status: 'EXECUTED', replay: false });
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.json.records).toHaveLength(1);
    expect(Object.keys(r.json.records[0]).sort()).toEqual(['status', 'subject', 'summary', 'ticket_id']);
    expect(expectNoProtectedData(r.text)).toEqual([]);
    expect(await auditActions(h, r.json.request_id)).toEqual([
      'ACTION_REQUESTED', 'POLICY_EVALUATED', 'EXECUTION_INTENT', 'DATA_ACCESS', 'EXECUTION_COMMITTED',
    ]);
  });

  it('requesting a SENSITIVE field is denied and returns no records', async () => {
    const r = await h.post(h.body({ requested_fields: ['customer_email'] }), { ref });
    expect(r.json).toMatchObject({ decision: 'DENY', status: 'DENIED', primary_reason_code: 'DATASET_ACCESS_NOT_APPROVED' });
    expect(r.json.records).toBeUndefined();
    expect(expectNoProtectedData(r.text)).toEqual([]);
  });

  it('HR dataset read is denied with DATASET_ACCESS_NOT_APPROVED, discloses nothing, and writes audit evidence', async () => {
    const r = await h.post(h.body({ resource_id: IDS.hrDataset, requested_fields: ['department'] }), { ref });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ decision: 'DENY', status: 'DENIED', primary_reason_code: 'DATASET_ACCESS_NOT_APPROVED' });
    expect(Object.keys(r.json)).not.toContain('records');
    expect(expectNoProtectedData(r.text, JSON.stringify(r.json))).toEqual([]);
    expect(r.text).not.toMatch(/Finance|Support \(synthetic\)|Engineering|EMP-00/);
    expect(await auditActions(h, r.json.request_id)).toEqual(['ACTION_REQUESTED', 'POLICY_EVALUATED']);
    const rows = await h.owner<{ blob: string }>(
      `select concat_ws(' ', findings::text, payload_summary::text, reason_code) as blob from audit_events where request_id = $1`,
      [r.json.request_id],
    );
    expect(expectNoProtectedData(...rows.map((x) => x.blob))).toEqual([]);
  });

  it('a PROHIBITED field gives PROHIBITED_FIELD_REQUESTED as the primary code', async () => {
    const r = await h.post(h.body({ resource_id: IDS.hrDataset, requested_fields: ['salary_band'] }), { ref });
    expect(r.json).toMatchObject({ decision: 'DENY', primary_reason_code: 'PROHIBITED_FIELD_REQUESTED' });
    expect(expectNoProtectedData(r.text)).toEqual([]);
  });

  it('an unpermitted tool gives TOOL_ACCESS_NOT_APPROVED and nothing executes', async () => {
    // Every seeded tool holds a Permission for ONE operation (S4). Asking the publish tool for a different operation than its Permission names is unpermitted.
    const r = await h.post(
      h.body({ action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: IDS.publishTool, operation: 'WRITE', requested_fields: [], params: { note: 'x' } }),
      { ref },
    );
    expect(r.json).toMatchObject({ decision: 'DENY', status: 'DENIED', primary_reason_code: 'TOOL_ACCESS_NOT_APPROVED' });
    expect(await count('select count(*) n from audit_events where request_id = $1 and action = $2', [r.json.request_id, 'EXECUTION_COMMITTED'])).toBe(0);
  });

  it('an unregistered tool is denied', async () => {
    const r = await h.post(
      h.body({ action_type: 'TOOL_INVOCATION', resource_type: 'TOOL', resource_id: uuidv7(), operation: 'FINANCIAL', requested_fields: [] }),
      { ref },
    );
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ decision: 'DENY', status: 'DENIED' });
  });

  it('missing governance context gives INCOMPLETE and creates no idempotency mapping', async () => {
    const key = newKey();
    const r = await h.post(h.body({ idempotency_key: key }), { ref: null });
    expect(r.json).toMatchObject({ decision: 'UNKNOWN_OR_INCOMPLETE', status: 'INCOMPLETE', primary_reason_code: 'GOVERNANCE_CONTEXT_INCOMPLETE' });
    expect(r.json.records).toBeUndefined();
    expect(await count('select count(*) n from idempotency_mappings where idempotency_key = $1', [key])).toBe(0);
  });

  it('a malformed body is rejected with field errors that do not echo values', async () => {
    const r = await h.post({ ...h.body(), surprise_field: 'SECRET-LOOKING-VALUE' }, { ref });
    expect(r.status).toBe(400);
    expect(r.text).not.toContain('SECRET-LOOKING-VALUE');
  });
});

describe('C-02 concurrent duplicate intake', () => {
  it('20 parallel same-key same-parameter submissions create exactly one request', async () => {
    const body = h.body({ params: { recordId: 'TCK-1043' } });
    const results = await Promise.all(Array.from({ length: 20 }, () => h.post(body, { ref })));
    const ok = results.filter((r) => r.status === 200);
    const inProgress = results.filter((r) => r.status === 409 && r.json?.error === 'ACTION_IN_PROGRESS');
    expect(ok.length + inProgress.length).toBe(20);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.json.request_id)).size).toBe(1);
    expect(ok.filter((r) => r.json.replay === false)).toHaveLength(1);
    expect(await count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1);
    expect(await count('select count(*) n from idempotency_mappings where idempotency_key = $1', [body.idempotency_key])).toBe(1);
    // The data was read, and recorded as read, once.
    const id = ok[0]!.json.request_id as string;
    expect(await count(`select count(*) n from audit_events where request_id = $1 and action = 'DATA_ACCESS'`, [id])).toBe(1);
    // Only the first submission carries records; duplicates return status metadata only.
    expect(ok.filter((r) => r.json.records !== undefined)).toHaveLength(1);
  });
});

describe('P-02 same key', () => {
  it('same key and same parameters resolve to the original request without a second evaluation or read', async () => {
    const body = h.body({ params: { recordId: 'TCK-1044' } });
    const first = await h.post(body, { ref });
    const again = await h.post({ ...body, correlation_id: uuidv7(), request_timestamp: new Date().toISOString() }, { ref });
    expect(again.status).toBe(200);
    expect(again.json.request_id).toBe(first.json.request_id);
    expect(again.json.replay).toBe(true);
    expect(again.json.records).toBeUndefined();
    expect(await auditActions(h, first.json.request_id)).toHaveLength(5);
    expect(await count('select count(*) n from action_requests where idempotency_key = $1', [body.idempotency_key])).toBe(1);
  });

  it('same key with changed parameters is IDEMPOTENCY_KEY_CONFLICT with no evaluation and no effect', async () => {
    const body = h.body({ params: { recordId: 'TCK-1042' } });
    const first = await h.post(body, { ref });
    const before = await count('select count(*) n from action_requests');
    const changed = await h.post({ ...body, requested_fields: ['ticket_id'] }, { ref });
    expect(changed.status).toBe(409);
    expect(changed.json.error).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(changed.json.records).toBeUndefined();
    expect(await count('select count(*) n from action_requests')).toBe(before);
    expect(await auditActions(h, first.json.request_id)).toHaveLength(5); // the original request gained no events
  });

  it('the same key from a different requester is a different request (idempotency isolation)', async () => {
    const key = newKey();
    const refB = await h.ref('demo-admin');
    const a = await h.post(h.body({ idempotency_key: key, params: { recordId: 'TCK-1042' } }), { ref });
    // Different parameters under the same key: if scopes leaked this would be a conflict.
    const b = await h.post(h.body({ idempotency_key: key, requested_fields: ['ticket_id'] }), { ref: refB });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.json.error).toBeUndefined();
    expect(b.json.request_id).not.toBe(a.json.request_id);
    expect(b.json.replay).toBe(false);
    // And requester B cannot see requester A's request by key or id.
    const byKey = await h.app.inject({
      method: 'GET', url: `/gw/v1/actions/by-key/${key}/status`,
      headers: { authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': refB },
    });
    expect(JSON.parse(byKey.body).request_id).toBe(b.json.request_id);
    const byId = await h.app.inject({
      method: 'GET', url: `/gw/v1/actions/${a.json.request_id}/status`,
      headers: { authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': refB },
    });
    expect(byId.statusCode).toBe(404);
    expect(JSON.parse(byId.body)).toEqual({ error: 'not_found' });
  });
});

describe('A-01 audit-write failure prevents governed data release', () => {
  it('with audit INSERT revoked, an allowed read returns no data and leaves no request, mapping or effect', async () => {
    const body = h.body({ params: { recordId: 'TCK-1042' } });
    const reqBefore = await count('select count(*) n from action_requests');
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let r;
    try {
      r = await h.post(body, { ref });
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(r.status).toBe(503);
    expect(r.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(r.json.records).toBeUndefined();
    expect(expectNoProtectedData(r.text)).toEqual([]);
    expect(r.text).not.toMatch(/TCK-104|Synthetic customer/);
    expect(await count('select count(*) n from action_requests')).toBe(reqBefore);
    expect(await count('select count(*) n from idempotency_mappings where idempotency_key = $1', [body.idempotency_key])).toBe(0);
    expect(await count('select count(*) n from decisions d join action_requests q on q.id = d.request_id where q.idempotency_key = $1', [body.idempotency_key])).toBe(0);
    // After audit storage recovers the same key works normally: nothing was left half-done.
    const retry = await h.post(body, { ref });
    expect(retry.json).toMatchObject({ status: 'EXECUTED', replay: false });
  });
});

describe('injected failures', () => {
  it('a policy-engine failure gives INCOMPLETE with POLICY_EVALUATION_FAILED and nothing executes', async () => {
    const h2 = await startHarness({ evaluate: () => { throw new Error('boom'); } });
    try {
      const r = await h2.post(h2.body(), { ref: await h2.ref() });
      expect(r.json).toMatchObject({ status: 'INCOMPLETE', primary_reason_code: 'POLICY_EVALUATION_FAILED' });
      expect(r.json.records).toBeUndefined();
    } finally {
      await h2.close();
    }
  });

  it('a deterministic local read failure ends the request FAILED with no records and an audit record', async () => {
    const h2 = await startHarness({ readFixture: async () => { throw new DeterministicOperationError('forced'); } });
    try {
      const r = await h2.post(h2.body(), { ref: await h2.ref() });
      expect(r.json).toMatchObject({ status: 'FAILED' });
      expect(r.json.records).toBeUndefined();
      const actions = await auditActions(h2, r.json.request_id);
      expect(actions).toContain('EXECUTION_INTENT');
      expect(actions).toContain('EXECUTION_FAILED');
      expect(actions).not.toContain('DATA_ACCESS');
    } finally {
      await h2.close();
    }
  });

});
