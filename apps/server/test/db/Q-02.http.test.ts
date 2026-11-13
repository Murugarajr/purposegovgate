import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, PROTECTED_MARKERS, startHarness, type Harness } from './harness';

const ORIGIN = 'http://localhost:4000';
let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h.close());

describe('Q-02 protected values never appear at HTTP surfaces, audit rows or logs', () => {
  it('positive control: the scan really detects a planted protected value', async () => {
    const { expectNoProtectedData } = await import('./harness');
    expect(expectNoProtectedData('x PROHIBITED-MARKER-BAND-A y')).toEqual(['PROHIBITED-MARKER']);
    expect(expectNoProtectedData('{"customer_email":"alex.synthetic@example.test"}')).toEqual(['alex.synthetic']);
    // And the seeded fixtures really hold those values, so absence elsewhere is meaningful.
    const hr = await h.owner<{ n: string }>(`select count(*) n from hr_records_demo where salary_band like 'PROHIBITED-MARKER%'`);
    const em = await h.owner<{ n: string }>(`select count(*) n from support_tickets_demo where customer_email like 'alex.synthetic%'`);
    expect([hr[0]!.n, em[0]!.n]).toEqual(['3', '1']);
  });

  it('after allowed, denied, prohibited and incomplete flows, no protected value is present anywhere', async () => {
    const ref = await h.ref();
    const outputs: string[] = [];
    const run = async (b: Record<string, unknown>, r: string | null = ref) => outputs.push((await h.post(b, { ref: r })).text);

    await run(h.body({ params: { recordId: 'TCK-1042' } }));
    await run(h.body({ requested_fields: ['customer_email'] }));
    await run(h.body({ requested_fields: ['ticket_id', 'customer_email'], params: { recordId: 'TCK-1043' } }));
    await run(h.body({ resource_id: IDS.hrDataset, requested_fields: ['department'] }));
    await run(h.body({ resource_id: IDS.hrDataset, requested_fields: ['salary_band', 'performance_notes'] }));
    await run(h.body({ resource_id: IDS.hrDataset, requested_fields: ['employee_id'], params: { recordId: 'EMP-001' } }));
    await run(h.body(), null);

    // Human API: administrator sees everything the timeline offers, including Findings.
    const login = await h.app.inject({
      method: 'POST', url: '/api/v1/login', headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'demo-admin', password: h.secrets.passwords['demo-admin'] }),
    });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/requests', headers: { cookie } });
    outputs.push(list.body);
    const requests = JSON.parse(list.body).requests as { id: string }[];
    expect(requests.length).toBeGreaterThanOrEqual(7);
    for (const r of requests.slice(0, 8)) {
      const t = await h.app.inject({ method: 'GET', url: `/api/v1/requests/${r.id}/timeline`, headers: { cookie } });
      expect(t.statusCode).toBe(200);
      outputs.push(t.body);
    }
    // Status lookups.
    outputs.push((await h.app.inject({ method: 'GET', url: `/gw/v1/actions/${requests[0]!.id}/status`, headers: { authorization: `Bearer ${h.secrets.integrationKey}`, 'x-pgg-requester-session': ref } })).body);

    // Audit rows in full, as the database owner sees them.
    const audit = await h.owner<{ row: string }>('select a::text as row from audit_events a');
    expect(audit.length).toBeGreaterThan(10);
    const decisions = await h.owner<{ row: string }>('select d::text as row from decisions d');
    const requestsRows = await h.owner<{ row: string }>('select r::text as row from action_requests r');

    for (const marker of PROTECTED_MARKERS) {
      for (const [label, texts] of Object.entries({
        responses: outputs,
        audit: audit.map((x) => x.row),
        decisions: decisions.map((x) => x.row),
        requests: requestsRows.map((x) => x.row),
        logs: h.logs,
      })) {
        expect(texts.filter((t) => t.includes(marker)), `${marker} found in ${label}`).toEqual([]);
      }
    }
  });

  it('logs never contain credentials: integration key, requester reference, cookie, CSRF token, password', async () => {
    const ref = await h.ref();
    await h.post(h.body(), { ref });
    await h.post(h.body(), { key: 'itk_wrong-key-that-is-long-enough-to-parse', ref });
    const login = await h.app.inject({
      method: 'POST', url: '/api/v1/login', headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'demo-requester', password: h.secrets.passwords['demo-requester'] }),
    });
    const cookieHeader = String(login.headers['set-cookie']);
    const cookieValue = cookieHeader.split(';')[0]!.split('=')[1]!;
    const csrf = JSON.parse(login.body).csrfToken as string;
    await h.app.inject({ method: 'GET', url: '/api/v1/session', headers: { cookie: cookieHeader.split(';')[0]!, 'x-csrf-token': csrf } });
    const all = h.logs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    for (const secret of [h.secrets.integrationKey, ref, cookieValue, csrf, h.secrets.passwords['demo-requester']!, h.secrets.sessionSecret, h.secrets.digestKey, h.secrets.agentInboundKey, 'itk_wrong-key']) {
      expect(all.includes(secret), 'a credential appeared in the logs').toBe(false);
    }
  });

  it('a mis-seeded permission for a SENSITIVE field still cannot release the value (defense in depth)', async () => {
    const original = await h.owner<{ allowed_fields: string[] }>(`select allowed_fields from permissions where id = '00000000-0000-4000-8000-000000000201'`);
    await h.owner(
      `select pg_advisory_xact_lock(5201);
       update permissions set allowed_fields = array['ticket_id','customer_email'] where id = '00000000-0000-4000-8000-000000000201'`,
    );
    try {
      const r = await h.post(h.body({ requested_fields: ['ticket_id', 'customer_email'], params: { recordId: 'TCK-1042' } }), { ref: await h.ref() });
      expect(r.text).not.toContain('alex.synthetic');
      const rows = await h.owner<{ row: string }>('select a::text as row from audit_events a');
      expect(rows.some((x) => x.row.includes('alex.synthetic'))).toBe(false);
      if (r.json.records) {
        expect(JSON.stringify(r.json.records)).not.toContain('@');
      }
    } finally {
      const arr = original[0]!.allowed_fields.map((f) => `'${f}'`).join(',');
      await h.owner(`select pg_advisory_xact_lock(5201); update permissions set allowed_fields = array[${arr}] where id = '00000000-0000-4000-8000-000000000201'`);
    }
  });
});
