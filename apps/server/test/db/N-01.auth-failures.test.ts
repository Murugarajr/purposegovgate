import { uuidv7 } from '@pgg/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, hashKey, startHarness, type Harness } from './harness';

let h: Harness;
let ref: string;
beforeAll(async () => {
  h = await startHarness();
  ref = await h.ref();
});
afterAll(async () => h.close());

const count = async (sqlText: string, params: unknown[] = []) => Number((await h.owner<{ n: string }>(sqlText, params))[0]!.n);
const newKey = () => uuidv7().replaceAll('-', '');

describe('N-01 gateway authentication', () => {
  it('no integration key gives 401, nothing is evaluated, and the failure is audited', async () => {
    const before = await count(`select count(*) n from audit_events where action = 'GATEWAY_AUTHENTICATION_FAILED'`);
    const reqs = await count('select count(*) n from action_requests');
    const r = await h.post(h.body(), { key: null, ref });
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: 'unauthorized' });
    expect(await count(`select count(*) n from audit_events where action = 'GATEWAY_AUTHENTICATION_FAILED'`)).toBe(before + 1);
    expect(await count('select count(*) n from action_requests')).toBe(reqs);
  });

  it('a wrong integration key gives 401 with an identical body', async () => {
    const r = await h.post(h.body(), { key: 'itk_this-is-not-the-key-but-is-long-enough', ref });
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: 'unauthorized' });
  });

  it('a malformed Authorization header gives 401', async () => {
    const r = await h.post(h.body(), { key: null, ref, headers: { authorization: 'Basic abc' } });
    expect(r.status).toBe(401);
  });

  it('an unauthenticated status lookup is rejected too', async () => {
    const res = await h.app.inject({ method: 'GET', url: `/gw/v1/actions/${uuidv7()}/status` });
    expect(res.statusCode).toBe(401);
  });

  it('a human session cookie never authenticates to the Gateway', async () => {
    const login = await h.app.inject({
      method: 'POST', url: '/api/v1/login',
      headers: { origin: 'http://localhost:4000', 'content-type': 'application/json' },
      payload: JSON.stringify({ username: 'demo-requester', password: h.secrets.passwords['demo-requester'] }),
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const r = await h.post(h.body(), { key: null, ref, headers: { cookie } });
    expect(r.status).toBe(401);
    const s = await h.app.inject({ method: 'GET', url: `/gw/v1/actions/${uuidv7()}/status`, headers: { cookie } });
    expect(s.statusCode).toBe(401);
  });

  it('integration keys are stored only as SHA-256 hashes, never as the key itself', async () => {
    const rows = await h.owner<{ id: string; key_hash: string | null }>('select id, key_hash from integrations');
    expect(rows.every((x) => x.key_hash === null || /^[0-9a-f]{64}$/.test(x.key_hash))).toBe(true); // every integration, including any added by other tests; NULL means no credential was issued (R2.3)
    const seeded = rows.find((x) => x.id === IDS.integration)!;
    expect(seeded.key_hash).toBe(hashKey(h.secrets.integrationKey));
    expect(JSON.stringify(rows)).not.toContain(h.secrets.integrationKey);
  });
});

describe('N-01 caller identity claims', () => {
  it('a body agent_id that does not match the authenticated agent gives CALLER_IDENTITY_MISMATCH', async () => {
    const r = await h.post(h.body({ agent_id: uuidv7() }), { ref });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('CALLER_IDENTITY_MISMATCH');
    expect(r.json.records).toBeUndefined();
  });

  it('a body requester_user_id that does not match the reference gives CALLER_IDENTITY_MISMATCH', async () => {
    const r = await h.post(h.body({ requester_user_id: uuidv7() }), { ref });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('CALLER_IDENTITY_MISMATCH');
  });

  it('matching identity claims are accepted but add nothing: the agent comes from the credential', async () => {
    const r = await h.post(h.body({ agent_id: IDS.agent }), { ref });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe('EXECUTED');
  });
});

describe('N-01 requester context validation', () => {
  const expectIncomplete = async (label: string, requesterRef: string | null, extra: Record<string, unknown> = {}) => {
    const key = newKey();
    const r = await h.post(h.body({ idempotency_key: key, ...extra }), { ref: requesterRef });
    expect(r.status, label).toBe(200);
    expect(r.json, label).toMatchObject({ status: 'INCOMPLETE', primary_reason_code: 'GOVERNANCE_CONTEXT_INCOMPLETE' });
    expect(r.json.records, label).toBeUndefined();
    expect(await count('select count(*) n from idempotency_mappings where idempotency_key = $1', [key]), label).toBe(0);
  };

  it('a missing reference is incomplete', () => expectIncomplete('missing', null));
  it('a forged reference is incomplete', () => expectIncomplete('forged', 'pgg_rsr_' + 'A'.repeat(43)));
  it('a reference without the issuer prefix is incomplete', () => expectIncomplete('prefix', 'x'.repeat(43)));
  it('an expired reference is incomplete', async () => expectIncomplete('expired', await h.ref('demo-requester', { ttlSeconds: -30 })));
  it('a bare user id (no reference) is incomplete', async () => {
    const acct = await h.owner<{ id: string }>(`select id from accounts where username = 'demo-requester'`);
    await expectIncomplete('bare user id', null, { requester_user_id: acct[0]!.id });
  });

  it('a reference bound to a different integration is incomplete', async () => {
    const otherId = '00000000-0000-4000-8000-0000000000e9';
    // It only has to EXIST (a reference bound to another integration). It is RETIRED so the demo console, which binds to the single ACTIVE
    // integration that holds a credential, is never made ambiguous by a leftover row. Governance tables need the exclusive lock even for the owner.
    await h.owner(
      `select pg_advisory_xact_lock(5201);
       insert into integrations (id, name, description, agent_id, key_hash, status)
       values ('${otherId}', 'Second test integration', 'test only', '${IDS.agent}', '${hashKey('another-integration-key-for-binding-test')}', 'RETIRED')
       on conflict (id) do update set status = 'RETIRED'`,
    );
    await expectIncomplete('wrong integration', await h.ref('demo-requester', { integrationId: otherId }));
  });

  it('a reference from another environment generation gives ENVIRONMENT_GENERATION_MISMATCH with no effect', async () => {
    const key = newKey();
    const old = await h.ref('demo-requester', { generation: uuidv7() });
    const reqs = await count('select count(*) n from action_requests');
    const r = await h.post(h.body({ idempotency_key: key }), { ref: old });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('ENVIRONMENT_GENERATION_MISMATCH');
    expect(await count('select count(*) n from action_requests')).toBe(reqs);
    expect(await count('select count(*) n from idempotency_mappings where idempotency_key = $1', [key])).toBe(0);
  });

  it('a body from another environment generation is rejected without evaluation', async () => {
    const r = await h.post(h.body({ environment_generation: uuidv7() }), { ref });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('ENVIRONMENT_GENERATION_MISMATCH');
  });

  it('references are stored only as hashes', async () => {
    const rows = await h.owner<{ ref_hash: string }>('select ref_hash from requester_session_refs');
    expect(rows.some((x) => x.ref_hash === ref)).toBe(false);
    expect(rows.every((x) => /^[0-9a-f]{64}$/.test(x.ref_hash))).toBe(true);
  });
});
