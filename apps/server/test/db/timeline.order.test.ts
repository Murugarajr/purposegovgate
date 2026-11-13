import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from './harness';

const ORIGIN = 'http://localhost:4000';
let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h.close());

async function login(username: string) {
  const res = await h.app.inject({
    method: 'POST', url: '/api/v1/login', headers: { origin: ORIGIN, 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password: h.secrets.passwords[username] }),
  });
  return String(res.headers['set-cookie']).split(';')[0]!;
}

describe('timeline ordering and visibility (R15.9)', () => {
  it('orders events by numeric sequence even when sequence numbers cross a digit boundary', async () => {
    // Move the identity sequence forward (never back: that would collide with rows other tests wrote) to just below the next
    // power of ten, so this request's events straddle it. A text sort would then put 1000 before 998.
    const max = Number((await h.owner<{ m: string }>('select coalesce(max(seq), 0)::text m from audit_events'))[0]!.m);
    const boundary = 10 ** String(max + 5).length;
    await h.owner(`select setval(pg_get_serial_sequence('pgg.audit_events', 'seq'), ${boundary - 3})`);
    const ref = await h.ref();
    const r = await h.post(h.body({ params: { recordId: 'TCK-1042' } }), { ref });
    const cookie = await login('demo-admin');
    const t = await h.app.inject({ method: 'GET', url: `/api/v1/requests/${r.json.request_id}/timeline`, headers: { cookie } });
    const seqs = (JSON.parse(t.body).events as { seq: string }[]).map((e) => Number(e.seq));
    expect(seqs).toHaveLength(5);
    expect(seqs.some((n) => n < boundary) && seqs.some((n) => n >= boundary)).toBe(true); // the case really crosses a digit boundary
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('shows the requester only their own requests and timelines; privileged roles see all', async () => {
    const adminRef = await h.ref('demo-admin');
    const adminReq = await h.post(h.body(), { ref: adminRef });
    const requester = await login('demo-requester');
    const admin = await login('demo-admin');

    const own = await h.app.inject({ method: 'GET', url: '/api/v1/requests', headers: { cookie: requester } });
    const ownIds = (JSON.parse(own.body).requests as { id: string; requester: string }[]);
    expect(ownIds.every((x) => x.requester === 'Demo Support Requester (synthetic)')).toBe(true);
    expect(ownIds.some((x) => x.id === adminReq.json.request_id)).toBe(false);

    const foreign = await h.app.inject({ method: 'GET', url: `/api/v1/requests/${adminReq.json.request_id}/timeline`, headers: { cookie: requester } });
    const missing = await h.app.inject({ method: 'GET', url: '/api/v1/requests/00000000-0000-4000-8000-0000000000aa/timeline', headers: { cookie: requester } });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(missing.body); // not-visible and nonexistent look the same

    const seen = await h.app.inject({ method: 'GET', url: `/api/v1/requests/${adminReq.json.request_id}/timeline`, headers: { cookie: admin } });
    expect(seen.statusCode).toBe(200);
  });

  it('Findings are shown to Administrator, Auditor and Reviewer only', async () => {
    const ref = await h.ref();
    const denied = await h.post(h.body({ requested_fields: ['customer_email'] }), { ref });
    const url = `/api/v1/requests/${denied.json.request_id}/timeline`;
    const own = JSON.parse((await h.app.inject({ method: 'GET', url, headers: { cookie: await login('demo-requester') } })).body);
    const admin = JSON.parse((await h.app.inject({ method: 'GET', url, headers: { cookie: await login('demo-admin') } })).body);
    const owner = JSON.parse((await h.app.inject({ method: 'GET', url, headers: { cookie: await login('demo-data-owner') } })).body);
    expect(own.events.every((e: { findings?: unknown }) => e.findings === undefined)).toBe(true);
    expect(owner.events.every((e: { findings?: unknown }) => e.findings === undefined)).toBe(true);
    expect(admin.events.some((e: { findings?: unknown[] }) => Array.isArray(e.findings) && e.findings.length > 0)).toBe(true);
  });
});
