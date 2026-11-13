import { uuidv7 } from '@pgg/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, startHarness, type Harness } from './harness';

let h: Harness;
let ref: string;
beforeAll(async () => {
  h = await startHarness();
  ref = await h.ref();
});
afterAll(async () => h.close());

const get = (url: string, r = ref) =>
  h.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': r } });

describe('P-05 a completed read is never delivered again', () => {
  it('a matching retry and both status lookups return status metadata and no records', async () => {
    const body = h.body({ params: { recordId: 'TCK-1042' } });
    const first = await h.post(body, { ref });
    expect(first.json.records).toHaveLength(1);

    const retry = await h.post(body, { ref });
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ request_id: first.json.request_id, status: 'EXECUTED', replay: true });
    expect(retry.json.records).toBeUndefined();
    expect(retry.text).not.toMatch(/Damaged item|alex\.synthetic/);

    for (const url of [`/gw/v1/actions/${first.json.request_id}/status`, `/gw/v1/actions/by-key/${body.idempotency_key}/status`]) {
      const res = await get(url);
      const j = JSON.parse(res.body);
      expect(res.statusCode).toBe(200);
      expect(j).toMatchObject({ request_id: first.json.request_id, status: 'EXECUTED' });
      expect(j.records).toBeUndefined();
      expect(j.outcome_reference).toEqual(expect.any(String));
      expect(res.body).not.toMatch(/Damaged item|alex\.synthetic/);
      expect(res.headers['cache-control']).toContain('no-store');
    }
  });

  it('a denied request retried returns the same denial and nothing else', async () => {
    const body = h.body({ resource_id: IDS.hrDataset, requested_fields: ['department'] });
    const first = await h.post(body, { ref });
    const retry = await h.post(body, { ref });
    expect(retry.json).toMatchObject({ request_id: first.json.request_id, status: 'DENIED', primary_reason_code: 'DATASET_ACCESS_NOT_APPROVED', replay: true });
    expect(retry.json.records).toBeUndefined();
  });

  it('unknown, malformed and foreign ids return the same not-found response', async () => {
    const other = await h.ref('demo-admin');
    const mine = await h.post(h.body(), { ref });
    const a = await get(`/gw/v1/actions/${uuidv7()}/status`);
    const b = await get(`/gw/v1/actions/${mine.json.request_id}/status`, other);
    const c = await get('/gw/v1/actions/not-a-uuid/status');
    expect([a.statusCode, b.statusCode, c.statusCode]).toEqual([404, 404, 404]);
    expect(a.body).toBe(b.body);
    expect(a.body).toBe(c.body);
  });

  it('a lookup with an invalid requester reference is rejected, not answered', async () => {
    const mine = await h.post(h.body(), { ref });
    const res = await get(`/gw/v1/actions/${mine.json.request_id}/status`, 'pgg_rsr_' + 'Z'.repeat(43));
    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.body).status).toBeUndefined();
  });
});
