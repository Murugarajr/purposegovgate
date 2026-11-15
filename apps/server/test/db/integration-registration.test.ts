import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import type { Db } from '../../src/db/pool';
import { CredentialError, issueIntegrationCredential, revokeIntegrationCredential } from '../../src/integration-credentials';
import { lookupStatus } from '../../src/intake/status';
import { sha256Hex } from '../../src/security/hash';
import { createBarrierDb, type BarrierDb } from './barrier';
import { IDS, startHarness, type Harness } from './harness';
import { GOV, refundKit } from './refund-kit';
import { govKit } from './gov-kit';
import { REPO_ROOT, TEST_DB_NAME, assertTestDatabaseName } from './test-target';
// R2.3 (task: integration registration). Everything runs through the REAL routes: Administrator registration over HTTP (session, CSRF, Origin), the operator
// credential functions on the operator database role, and the real gateway for intake, approval, execution, retries and status. The barrier is the
// test-only driver wrapper (barrier.ts): it pauses one governed transaction while it really holds its lock. Nothing in src/ exists for the tests.
let h: Harness;
let k: ReturnType<typeof refundKit>;
let g: ReturnType<typeof govKit>;
let bdb: BarrierDb;
let operator: Db;
let opBdb: BarrierDb;
let vendorId: string;
const OP = 'operator-test';
const created: string[] = [];
beforeAll(async () => {
  h = await startHarness({}, {}, { makeDb: (url) => (bdb = createBarrierDb(url)).db });
  assertTestDatabaseName(TEST_DB_NAME);
  opBdb = createBarrierDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 4 }); // the operator role through the same test-only driver wrapper
  operator = opBdb.db;
  k = refundKit(h);
  g = govKit(h, k);
  vendorId = (await h.owner<{ id: string }>('select id from vendors order by id limit 1'))[0]!.id;
}, 120_000);
afterAll(async () => {
  bdb.disarm();
  opBdb.disarm();
  // Leave no extra ACTIVE credentialed integration behind: the demo console binds to exactly one.
  if (created.length && created.every((id) => /^[0-9a-f-]{36}$/.test(id))) await k.govern(`update integrations set status = 'RETIRED' where id in (${created.map((id) => `'${id}'`).join(',')})`);
  await g.closeOpen();
  await g.resetBaseline();
  await operator.destroy();
  await h.close();
});
const meta = (over: Record<string, unknown> = {}) => ({
  name: 'Replacement agent runtime', vendor_id: vendorId, version: '2.0.0', owner_account_id: GOV.acct.business,
  description: 'A test integration registered through the application.', agent_id: IDS.agent, status: 'ACTIVE', ...over,
});
const register = (over: Record<string, unknown> = {}, who = 'demo-admin') => k.gov(who, 'integrations', meta(over));
async function newIntegration(over: Record<string, unknown> = {}): Promise<{ id: string; key: string }> {
  const r = await register(over);
  if (r.status !== 201) throw new Error(`register failed: ${r.status} ${r.text}`);
  const id = r.json.integration.id as string;
  created.push(id);
  const { key } = await issueIntegrationCredential(operator, { integrationId: id, operatorId: OP });
  return { id, key };
}
const row = (id: string) => h.owner<{ status: string; key_hash: string | null; version: string | null; owner_account_id: string | null; registered_by: string | null; vendor_id: string | null }>('select status, key_hash, version, owner_account_id, registered_by, vendor_id from integrations where id = $1', [id]).then((r) => r[0]!);
const audits = (action: string, resourceId: string) => h.owner<{ actor_id: string; actor_type: string; payload_summary: any; reason_code: string | null }>('select actor_id, actor_type, payload_summary, reason_code from audit_events where action = $1 and resource_id = $2 order by seq', [action, resourceId]);
const countAudits = (action: string) => k.count('select count(*) n from audit_events where action = $1', [action]);
/** A refund submitted through a given integration, like the agent does. */
async function submitVia(integ: { id: string; key: string }, extra: { params?: Record<string, string>; idem?: string } = {}) {
  const ref = await h.ref('demo-requester', { integrationId: integ.id });
  const idem = extra.idem ?? k.newKey();
  const body = k.refundBody({ idempotency_key: idem }, extra.params);
  const r = await h.post(body, { ref, key: integ.key });
  const task = r.json?.request_id ? await k.taskOf(r.json.request_id) : undefined;
  return { requestId: r.json?.request_id as string, idem, body, ref, taskId: task?.id ?? '', digest: task ? Buffer.from(task.request_digest).toString('hex') : '', status: r.status, json: r.json };
}
const approve = (s: { taskId: string; digest: string }) => k.decide(s.taskId, 'demo-business-owner', { decision: 'APPROVE', request_digest: s.digest });
async function authorizedVia(integ: { id: string; key: string }) {
  const s = await submitVia(integ);
  expect((await approve(s)).status).toBe(200);
  return s;
}
const lookupVia = (integ: { key: string }, kind: 'id' | 'key', value: string, ref: string) =>
  h.app.inject({ method: 'GET', url: kind === 'id' ? `/gw/v1/actions/${value}/status` : `/gw/v1/actions/by-key/${value}/status`, headers: { authorization: `Bearer ${integ.key}`, 'x-pgg-requester-session': ref } });
const retire = (id: string, reason = 'No longer used') => k.gov('demo-admin', `integrations/${id}/retire`, { reason });
const reqStatus = async (id: string) => (await k.requestOf(id))!;
/** Every text or jsonb column of every table in the schema, searched for an exact substring. Names only. */
async function whereFound(secret: string): Promise<string[]> {
  const cols = await h.owner<{ table_name: string; column_name: string }>(
    `select c.table_name, c.column_name from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
     where c.table_schema = 'pgg' and t.table_type = 'BASE TABLE' and c.data_type in ('text', 'jsonb', 'json', 'character varying') and c.table_name <> 'hr_records_demo'`);
  const hits: string[] = [];
  for (const c of cols) {
    const n = await k.count(`select count(*) n from "${c.table_name}" where strpos("${c.column_name}"::text, $1) > 0`, [secret]);
    if (n) hits.push(`${c.table_name}.${c.column_name}`);
  }
  return hits;
}

describe('R2.3 registration: metadata only, Administrator only', () => {
  it('records name, Vendor, version, owner, description and status; returns no key; the integration cannot authenticate yet; the governance document is untouched', async () => {
    const cfgBefore = await g.config();
    const auditBefore = await countAudits('INTEGRATION_REGISTERED');
    const r = await register({ name: 'Registered but not credentialed' });
    expect(r.status).toBe(201);
    const id = r.json.integration.id as string;
    created.push(id);
    expect(r.json.integration).toMatchObject({ name: 'Registered but not credentialed', vendor_id: vendorId, version: '2.0.0', owner_account_id: GOV.acct.business, description: 'A test integration registered through the application.', status: 'ACTIVE', credential: 'NOT_ISSUED' });
    expect(JSON.stringify(r.json)).not.toMatch(/pgg_int_|key_hash|"key"/); // no key field of any kind
    expect(Object.keys(r.json)).toEqual(['integration', 'credential', 'next_step']);
    expect(await row(id)).toMatchObject({ status: 'ACTIVE', key_hash: null, version: '2.0.0', owner_account_id: GOV.acct.business, registered_by: GOV.acct.admin, vendor_id: vendorId });
    // Metadata registration alone does not make it authenticatable: there is no credential to present, and no value matches a missing hash.
    for (const guess of ['', 'x'.repeat(40), sha256Hex('x'), 'null']) {
      const res = await h.post(h.body(), { key: guess || null, ref: await h.ref('demo-requester', { integrationId: id }) });
      expect(res.status, `guess ${guess.length}`).toBe(401);
    }
    // Audit: who, what, no secrets; the integration ID is the identity.
    const a = await audits('INTEGRATION_REGISTERED', id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_id: GOV.acct.admin, actor_type: 'USER' });
    expect(a[0]!.payload_summary).toMatchObject({ integration_id: id, name: 'Registered but not credentialed', version: '2.0.0', key_state: 'NOT_ISSUED' });
    expect(await countAudits('INTEGRATION_REGISTERED')).toBe(auditBefore + 1);
    // Integrations stay out of the governance document: no new configuration version, no integration anywhere in the exported document.
    const cfgAfter = await g.config();
    expect(cfgAfter.config_version).toBe(cfgBefore.config_version);
    expect(JSON.stringify(cfgAfter.document)).not.toContain(id);
    expect(Object.keys(cfgAfter.document)).not.toContain('integrations');
    // The Administrator's governance view lists it with a credential STATE only.
    const st = (await k.api('demo-admin', 'GET', '/api/v1/governance/state')).json;
    expect(st.integrations.find((i: any) => i.id === id)).toMatchObject({ credential: 'NOT_ISSUED', registeredVia: 'APPLICATION', metadataRecorded: true, version: '2.0.0', status: 'ACTIVE', vendor: expect.any(String), owner: expect.any(String) });
    expect(JSON.stringify(st)).not.toMatch(/key_hash|"keyHash"/);
  });

  it('R2.4: every missing field is named, blank values count as missing, and nothing is stored', async () => {
    const before = await k.count('select count(*) n from integrations');
    const empty = await k.gov('demo-admin', 'integrations', {});
    expect(empty.status).toBe(400);
    expect(empty.json.details.map((d: any) => d.field).sort()).toEqual(['agent_id', 'description', 'name', 'owner_account_id', 'status', 'vendor_id', 'version']);
    const blank = await register({ name: '   ', version: '', description: ' ' });
    expect(blank.status).toBe(400);
    expect(blank.json.details.map((d: any) => d.field).sort()).toEqual(['description', 'name', 'version']);
    const one = await k.gov('demo-admin', 'integrations', (({ owner_account_id: _o, ...rest }) => rest)(meta()));
    expect(one.json.details.map((d: any) => d.field)).toEqual(['owner_account_id']);
    expect((await register({ status: 'PENDING' })).status).toBe(400); // exactly ACTIVE or RETIRED (R2.5)
    expect((await k.gov('demo-admin', 'integrations', { ...meta(), key: 'pgg_int_attempt', key_hash: 'x' })).status).toBe(400); // there is no field through which a credential can enter
    expect(await k.count('select count(*) n from integrations')).toBe(before);
  });

  it('unknown or inactive references are each listed and nothing is stored or applied', async () => {
    const before = await k.count('select count(*) n from integrations');
    const r = await register({ vendor_id: '00000000-0000-4000-8000-0000000000ff', agent_id: '00000000-0000-4000-8000-0000000000fe', owner_account_id: '00000000-0000-4000-8000-0000000000fd' });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('INTEGRATION_INVALID');
    expect(r.json.problems.map((p: any) => p.field).sort()).toEqual(['agent_id', 'owner_account_id', 'vendor_id']);
    expect(await k.count('select count(*) n from integrations')).toBe(before);
  });

  it('only an authenticated Administrator, with a CSRF token and an allowed Origin: others are refused and the refusal is recorded; an integration key is not a credential on /api/v1', async () => {
    const before = await k.count('select count(*) n from integrations');
    const rejected = await countAudits('INTEGRATION_REGISTER_REJECTED');
    for (const who of ['demo-reviewer', 'demo-business-owner', 'demo-security-owner', 'demo-requester']) {
      const r = await register({}, who);
      expect(r.status, who).toBe(403);
      expect(r.json.error).toBe('GOVERNANCE_NOT_AUTHORIZED');
    }
    expect(await countAudits('INTEGRATION_REGISTER_REJECTED')).toBe(rejected + 4);
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/integrations', meta(), { csrf: false })).status).toBe(403);
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/integrations', meta(), { origin: 'http://evil.example' })).status).toBe(403);
    expect((await k.api('demo-admin', 'POST', '/api/v1/governance/integrations', meta(), { origin: null })).status).toBe(403);
    const noSession = await h.app.inject({ method: 'POST', url: '/api/v1/governance/integrations', headers: { origin: 'http://localhost:4000', 'content-type': 'application/json' }, payload: JSON.stringify(meta()) });
    expect(noSession.statusCode).toBe(401);
    const withKey = await h.app.inject({ method: 'POST', url: '/api/v1/governance/integrations', headers: { origin: 'http://localhost:4000', 'content-type': 'application/json', authorization: `Bearer ${h.secrets.integrationKey}` }, payload: JSON.stringify(meta()) });
    expect(withKey.statusCode).toBe(401); // an Agent principal holds no human role and no session
    expect(await k.count('select count(*) n from integrations')).toBe(before);
    // Retirement is Administrator-only too.
    const target = await newIntegration();
    expect((await k.gov('demo-reviewer', `integrations/${target.id}/retire`, { reason: 'x' })).status).toBe(403);
    expect((await row(target.id)).status).toBe('ACTIVE');
  });

  it('there is no delete: retirement is the only way to end an integration (R2.6)', async () => {
    const t = await newIntegration();
    const del = await h.app.inject({ method: 'DELETE', url: `/api/v1/governance/integrations/${t.id}`, headers: { origin: 'http://localhost:4000' } });
    expect([401, 404]).toContain(del.statusCode);
    expect(await k.count('select count(*) n from integrations where id = $1', [t.id])).toBe(1);
    expect(await h.owner(`select has_table_privilege('pgg_app', 'pgg.integrations', 'DELETE') as ok`)).toEqual([{ ok: false }]);
  });
});

describe('credential issuance: operator only, hash only, shown once, never re-issued automatically', () => {
  it('issues a 256-bit key, stores only its SHA-256, and the key works at the gateway; it appears nowhere in the database, the logs or any response', async () => {
    const r = await register({ name: 'Credential test' });
    const id = r.json.integration.id as string;
    created.push(id);
    const { key, integrationId } = await issueIntegrationCredential(operator, { integrationId: id, operatorId: OP });
    expect(integrationId).toBe(id);
    expect(key).toMatch(/^pgg_int_[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
    expect((await row(id)).key_hash).toBe(sha256Hex(key));
    const ref = await h.ref('demo-requester', { integrationId: id });
    expect((await h.post(h.body(), { key, ref })).status).toBe(200); // authenticates now
    expect(await whereFound(key)).toEqual([]);
    expect(h.logs.join('\n')).not.toContain(key);
    const state = await k.api('demo-admin', 'GET', '/api/v1/governance/state');
    expect(state.text).not.toContain(key);
    expect(state.json.integrations.find((i: any) => i.id === id).credential).toBe('ISSUED');
    // Audit: the operator, the integration ID and a label that is explicitly not an identifier. No key, no full hash.
    const a = await audits('INTEGRATION_CREDENTIAL_ISSUED', id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ actor_id: OP, actor_type: 'SYSTEM' });
    expect(a[0]!.payload_summary).toMatchObject({ integration_id: id, operator: OP });
    expect(JSON.stringify(a[0]!.payload_summary)).not.toContain(sha256Hex(key));
    expect(JSON.stringify(a[0]!.payload_summary)).not.toContain(key);
    expect(a[0]!.payload_summary.non_unique_label).toBe(sha256Hex(key).slice(0, 8));
  });

  it('a lost issuance response is never fixed by automatic re-issue: a second issue is refused and changes nothing; recovery is explicit revoke then issue', async () => {
    const r = await register({ name: 'Lost response' });
    const id = r.json.integration.id as string;
    created.push(id);
    const first = await issueIntegrationCredential(operator, { integrationId: id, operatorId: OP });
    const hash = (await row(id)).key_hash;
    await expect(issueIntegrationCredential(operator, { integrationId: id, operatorId: OP })).rejects.toMatchObject({ code: 'ALREADY_ISSUED' });
    expect((await row(id)).key_hash).toBe(hash); // unchanged: the first key still works, the second was never created
    expect(await countAudits('INTEGRATION_CREDENTIAL_ISSUED')).toBeGreaterThan(0);
    expect((await audits('INTEGRATION_CREDENTIAL_ISSUED', id))).toHaveLength(1);
    const ref = await h.ref('demo-requester', { integrationId: id });
    expect((await h.post(h.body(), { key: first.key, ref })).status).toBe(200);
    // Explicit recovery: revoke (stops authentication at once), then issue a new key. The old key never works again.
    await revokeIntegrationCredential(operator, { integrationId: id, operatorId: OP, reason: 'issuance output lost' });
    expect((await row(id)).key_hash).toBeNull();
    expect((await h.post(h.body(), { key: first.key, ref })).status).toBe(401);
    await expect(revokeIntegrationCredential(operator, { integrationId: id, operatorId: OP, reason: 'again' })).rejects.toMatchObject({ code: 'NOT_ISSUED' });
    const second = await issueIntegrationCredential(operator, { integrationId: id, operatorId: OP });
    expect(second.key).not.toBe(first.key);
    expect((await h.post(h.body(), { key: second.key, ref })).status).toBe(200);
    expect((await h.post(h.body(), { key: first.key, ref })).status).toBe(401);
    const lifecycle = (await h.owner<{ action: string; payload_summary: any }>(`select action, payload_summary from audit_events where resource_id = $1 and action like 'INTEGRATION_%' order by seq`, [id]));
    expect(lifecycle.map((x) => x.action)).toEqual(['INTEGRATION_REGISTERED', 'INTEGRATION_CREDENTIAL_ISSUED', 'INTEGRATION_CREDENTIAL_REVOKED', 'INTEGRATION_CREDENTIAL_ISSUED']);
    expect(JSON.stringify(lifecycle)).not.toContain(first.key);
    expect(JSON.stringify(lifecycle)).not.toContain(second.key);
    expect(await whereFound(first.key)).toEqual([]);
    expect(await whereFound(second.key)).toEqual([]);
  });

  it('refuses unknown, malformed and RETIRED integrations, a missing operator identity, and an audit failure leaves no credential at all', async () => {
    await expect(issueIntegrationCredential(operator, { integrationId: '00000000-0000-4000-8000-0000000000fa', operatorId: OP })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(issueIntegrationCredential(operator, { integrationId: 'not-an-id', operatorId: OP })).rejects.toBeInstanceOf(CredentialError);
    const r = await register({ name: 'Operator refusals' });
    const id = r.json.integration.id as string;
    created.push(id);
    await expect(issueIntegrationCredential(operator, { integrationId: id, operatorId: '' })).rejects.toMatchObject({ code: 'OPERATOR_REQUIRED' });
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_operator');
    try {
      await expect(issueIntegrationCredential(operator, { integrationId: id, operatorId: OP })).rejects.toBeTruthy();
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_operator');
    }
    expect((await row(id)).key_hash).toBeNull(); // rolled back: no credential without its audit evidence
    expect((await retire(id)).status).toBe(200);
    await expect(issueIntegrationCredential(operator, { integrationId: id, operatorId: OP })).rejects.toMatchObject({ code: 'NOT_ACTIVE' });
    expect((await row(id)).key_hash).toBeNull();
  });

  it('the operator command line prints the key once, alone, on stdout; refuses a second issue; never takes a key as an argument; revoke stops it', async () => {
    const r = await register({ name: 'CLI issuance' });
    const id = r.json.integration.id as string;
    created.push(id);
    // The command runs against pgg_test only (the name is forced here and asserted), as the operator role.
    const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'apps/server/src/operator.ts', ...args], { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, PGG_DB_NAME: TEST_DB_NAME, PGG_OPERATOR_ID: 'operator-cli-test' } });
    const issued = cli('issue-integration-key', '--integration', id);
    expect(issued.status, issued.stderr).toBe(0);
    expect(issued.stdout).toMatch(/^pgg_int_[A-Za-z0-9_-]{43}\n$/); // nothing but the key
    const key = issued.stdout.trim();
    expect(issued.stderr).not.toContain(key);
    expect((await row(id)).key_hash).toBe(sha256Hex(key));
    expect((await h.post(h.body(), { key, ref: await h.ref('demo-requester', { integrationId: id }) })).status).toBe(200);
    const again = cli('issue-integration-key', '--integration', id);
    expect(again.status).toBe(1);
    expect(again.stdout).toBe(''); // no key on a refusal
    expect(again.stderr).toContain('ALREADY_ISSUED');
    expect((await row(id)).key_hash).toBe(sha256Hex(key));
    expect(cli('revoke-integration-key', '--integration', id).status).toBe(2); // a reason is required
    const revoked = cli('revoke-integration-key', '--integration', id, '--reason', 'cli test');
    expect(revoked.status, revoked.stderr).toBe(0);
    expect(revoked.stdout).toBe('');
    expect((await h.post(h.body(), { key, ref: await h.ref('demo-requester', { integrationId: id }) })).status).toBe(401);
    expect(cli('issue-integration-key').status).toBe(2); // missing --integration
    expect(await whereFound(key)).toEqual([]);
  }, 60_000);

  it('concurrent issues and revocations are serialized by the exclusive lock: exactly one credential is ever valid, and it is the committed one', async () => {
    const mk = async (name: string) => { const r = await register({ name }); const id = r.json.integration.id as string; created.push(id); return id; };
    const authenticates = async (id: string, key: string) => (await h.post(h.body(), { key, ref: await h.ref('demo-requester', { integrationId: id }) })).status === 200;
    // Two simultaneous issues: one wins, the other is refused, and only the winner's key works.
    const a = await mk('Concurrent issue');
    const res = await Promise.allSettled([issueIntegrationCredential(operator, { integrationId: a, operatorId: OP }), issueIntegrationCredential(operator, { integrationId: a, operatorId: OP })]);
    const won = res.filter((x): x is PromiseFulfilledResult<{ integrationId: string; key: string }> => x.status === 'fulfilled');
    expect(won).toHaveLength(1);
    expect(res.filter((x) => x.status === 'rejected')).toHaveLength(1);
    expect((await row(a)).key_hash).toBe(sha256Hex(won[0]!.value.key));
    expect(await authenticates(a, won[0]!.value.key)).toBe(true);
    expect((await audits('INTEGRATION_CREDENTIAL_ISSUED', a))).toHaveLength(1);
    // A revoke racing a fresh issue on an integration that already holds a key: whichever order the lock gives, the result equals the committed state.
    const b = await mk('Concurrent revoke and issue');
    const first = (await issueIntegrationCredential(operator, { integrationId: b, operatorId: OP })).key;
    const [rev, iss] = await Promise.allSettled([revokeIntegrationCredential(operator, { integrationId: b, operatorId: OP, reason: 'race' }), issueIntegrationCredential(operator, { integrationId: b, operatorId: OP })]);
    expect(rev.status).toBe('fulfilled'); // the key existed, so the revoke always succeeds
    const hash = (await row(b)).key_hash;
    if (iss.status === 'fulfilled') {
      expect(hash).toBe(sha256Hex(iss.value.key)); // issue ran after the revoke
      expect(await authenticates(b, iss.value.key)).toBe(true);
    } else {
      expect(hash).toBeNull(); // issue ran first and was refused; the revoke then cleared the credential
    }
    expect(await authenticates(b, first)).toBe(false); // the revoked key never works again
  }, 60_000);

  it('the application database role cannot create, read back or change a credential even if the application were compromised', async () => {
    const c = await h.owner<{ ok: boolean }>(`select has_column_privilege('pgg_app', 'pgg.integrations', 'key_hash', 'UPDATE') as ok`);
    expect(c[0]!.ok).toBe(false);
    const i = await h.owner<{ ok: boolean }>(`select has_column_privilege('pgg_app', 'pgg.integrations', 'key_hash', 'INSERT') as ok`);
    expect(i[0]!.ok).toBe(false);
  });
});

describe('retirement (R2.5, R2.6): immediate, closes open local requests, keeps evidence', () => {
  it('stops every gateway path at once (new request, matching retry with receipt, status by id and key, execute), closes open requests, and keeps effects, receipts and history', async () => {
    const integ = await newIntegration();
    const other = await submitVia({ id: IDS.integration, key: h.secrets.integrationKey }); // an untouched request of another integration
    const done = await authorizedVia(integ);
    const doneExec = await k.execute(done.requestId, done.ref, undefined, integ.key);
    expect(doneExec.json).toMatchObject({ status: 'EXECUTED' });
    expect((await h.post(done.body, { ref: done.ref, key: integ.key })).json.receipt).toBeTruthy(); // before retirement the matching retry returns the stored receipt
    const refundsBefore = await k.refundRows(done.requestId);
    const receiptsBefore = await k.count('select count(*) n from execution_attempts where request_id = $1', [done.requestId]);
    const pending = await submitVia(integ); // AWAITING_APPROVAL with a PENDING task
    const approved = await authorizedVia(integ); // AUTHORIZED with an APPROVED approval
    expect(await reqStatus(pending.requestId)).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect(await reqStatus(approved.requestId)).toMatchObject({ status: 'AUTHORIZED' });
    const configBefore = (await g.config()).config_version;

    const r = await retire(integ.id, 'Replaced by a new runtime');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'RETIRED', denied_requests: 2, expired_requests: 0 });
    expect((await row(integ.id)).status).toBe('RETIRED');
    expect((await g.config()).config_version).toBe(configBefore); // not a governance-document change

    // Closed with existing conventions: DENIED, INTEGRATION_RETIRED, task and approval INVALIDATED (reason LIFECYCLE), never restored.
    for (const x of [pending, approved]) expect(await reqStatus(x.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED', previous_status: x === pending ? 'AWAITING_APPROVAL' : 'AUTHORIZED' });
    expect(await k.taskOf(pending.requestId)).toMatchObject({ status: 'INVALIDATED' });
    expect(await k.approvalOf(approved.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'LIFECYCLE' });
    const closedAudit = await h.owner<{ payload_summary: any; reason_code: string }>(`select payload_summary, reason_code from audit_events where action = 'ACTION_REQUEST_DENIED_BY_GOVERNANCE' and request_id = $1`, [approved.requestId]);
    expect(closedAudit[0]).toMatchObject({ reason_code: 'INTEGRATION_RETIRED', payload_summary: { closure: 'INTEGRATION_RETIRED', integration_id: integ.id, invalidation_reason: 'LIFECYCLE' } });
    // Authorized users see the stored closure reason in request metadata (the requester's own timeline); it is never part of a gateway response.
    const tl = await k.api('demo-requester', 'GET', `/api/v1/requests/${approved.requestId}/timeline`);
    expect(tl.status).toBe(200);
    expect(tl.text).toContain('INTEGRATION_RETIRED');
    // Preserved: the completed effect, its stored receipt rows, its approval and every historical audit event.
    expect(await reqStatus(done.requestId)).toMatchObject({ status: 'EXECUTED' });
    expect(await k.refundRows(done.requestId)).toBe(refundsBefore);
    expect(await k.count('select count(*) n from execution_attempts where request_id = $1', [done.requestId])).toBe(receiptsBefore);
    expect((await k.approvalOf(done.requestId))!.status).toBe('CONSUMED');
    // Another integration is untouched.
    expect(await reqStatus(other.requestId)).toMatchObject({ status: 'AWAITING_APPROVAL' });

    // No gateway path works through the retired integration, and each refusal is audited with the integration ID.
    const failedBefore = await countAudits('GATEWAY_AUTHENTICATION_FAILED');
    const freshRef = await h.ref('demo-requester', { integrationId: integ.id });
    expect((await h.post(k.refundBody({ idempotency_key: k.newKey() }), { ref: freshRef, key: integ.key })).status).toBe(401); // new request
    const retry = await h.post(done.body, { ref: freshRef, key: integ.key }); // matching retry of the completed refund: no receipt
    expect(retry.status).toBe(401);
    expect(retry.text).not.toContain('receipt');
    expect((await lookupVia(integ, 'id', done.requestId, freshRef)).statusCode).toBe(401);
    expect((await lookupVia(integ, 'key', done.idem, freshRef)).statusCode).toBe(401);
    expect((await k.execute(approved.requestId, freshRef, undefined, integ.key)).status).toBe(401);
    expect((await k.execute(done.requestId, freshRef, undefined, integ.key)).status).toBe(401); // the already-executed receipt path
    expect(await countAudits('GATEWAY_AUTHENTICATION_FAILED')).toBeGreaterThanOrEqual(failedBefore + 6);

    // Retirement is final, audited with the closure counts, and the integration is still listed with its history.
    // The retired caller learns nothing beyond the generic failure: no reason code, no mention of retirement or identity.
    const generic = await h.post(k.refundBody({ idempotency_key: k.newKey() }), { ref: freshRef, key: integ.key });
    expect(generic.json).toEqual({ error: 'unauthorized' });
    expect(generic.text).not.toMatch(/INTEGRATION_RETIRED|retired|AGENT_NOT/i);
    expect((await retire(integ.id)).status).toBe(409);
    const a = await audits('INTEGRATION_RETIRED', integ.id);
    expect(a).toHaveLength(1);
    expect(a[0]!.payload_summary).toMatchObject({ integration_id: integ.id, reason: 'Replaced by a new runtime', previous_status: 'ACTIVE', new_status: 'RETIRED', key_was_issued: true, denied: 2 });
    expect(JSON.stringify(a)).not.toContain(integ.key);
    const st = (await k.api('demo-admin', 'GET', '/api/v1/governance/state')).json;
    expect(st.integrations.find((i: any) => i.id === integ.id)).toMatchObject({ status: 'RETIRED' });
  }, 60_000);

  it('a replacement is a NEW identity: nothing of the old key, requests, approvals or receipts transfers to it', async () => {
    const oldI = await newIntegration({ name: 'Old runtime' });
    const done = await authorizedVia(oldI);
    expect((await k.execute(done.requestId, done.ref, undefined, oldI.key)).json.status).toBe('EXECUTED');
    expect((await retire(oldI.id)).status).toBe(200);
    const newI = await newIntegration({ name: 'New runtime' });
    expect(newI.id).not.toBe(oldI.id);
    expect(newI.key).not.toBe(oldI.key);
    // The old key still does not work, and the new integration cannot see or retry the old request: the same idempotency key is a different scope.
    const ref = await h.ref('demo-requester', { integrationId: newI.id });
    expect((await h.post(done.body, { ref: done.ref, key: oldI.key })).status).toBe(401);
    const fresh = await h.post(done.body, { ref, key: newI.key });
    expect(fresh.status).toBe(200);
    expect(fresh.json.request_id).not.toBe(done.requestId);
    expect(fresh.json.replay).toBe(false);
    expect((await lookupVia(newI, 'id', done.requestId, ref)).statusCode).toBe(404);
  });

  it('S4 amendment D3: a hosted request that has NOT reached its reservation is closed like any other open request (a DISPATCHED or stored result is covered in H-release.integration)', async () => {
    const integ = await newIntegration();
    const hostedLike = await authorizedVia(integ);
    const local = await submitVia(integ);
    // Mark one authorized request as HOSTED (a column the request guard does not lock): it is still pre-dispatch, so it is in the open set.
    await h.owner(`update action_requests set action_class = 'HOSTED' where id = $1`, [hostedLike.requestId]);
    expect((await retire(integ.id)).status).toBe(200);
    expect(await reqStatus(hostedLike.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect(await k.approvalOf(hostedLike.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'LIFECYCLE' });
    expect(await reqStatus(local.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED' });
  });

  it('retirement and every invalidation roll back together when its audit evidence cannot be written', async () => {
    const integ = await newIntegration();
    const pending = await submitVia(integ);
    const approved = await authorizedVia(integ);
    const snapshot = async () => ({
      integ: (await row(integ.id)).status, pending: await reqStatus(pending.requestId), approved: await reqStatus(approved.requestId),
      task: (await k.taskOf(pending.requestId))!.status, appr: (await k.approvalOf(approved.requestId))!.status, audits: await k.count('select count(*) n from audit_events'),
    });
    const before = await snapshot();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let failed;
    try {
      failed = await retire(integ.id);
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(failed.status).toBe(503);
    expect(failed.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(await snapshot()).toEqual(before);
    expect(before).toMatchObject({ integ: 'ACTIVE' });
    // The integration still works, and the same retirement succeeds once audit works. Nothing is restored afterwards.
    expect((await h.post(h.body(), { key: integ.key, ref: await h.ref('demo-requester', { integrationId: integ.id }) })).status).toBe(200);
    expect((await retire(integ.id)).status).toBe(200);
    expect((await reqStatus(approved.requestId)).status).toBe('DENIED');
  });
});

describe('retirement racing the real paths (a pre-lock authentication check alone must not let anything through)', () => {
  const waitShared = () => k.waitForLockWait(/pg_advisory_xact_lock_shared/);
  const waitExclusive = () => k.waitForLockWait(/pg_advisory_xact_lock\(/);

  it('intake authenticated before the retirement committed: it waits for L1, re-checks, is refused, and creates no request, mapping or decision', async () => {
    const integ = await newIntegration();
    const ref = await h.ref('demo-requester', { integrationId: integ.id });
    const idem = k.newKey();
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const ret = retire(integ.id);
    await armed.waitReached();
    const intake = h.post(k.refundBody({ idempotency_key: idem }), { ref, key: integ.key }); // passes the pre-lock check: the retirement has not committed
    expect(await waitShared(), 'the intake must be waiting for L1').toBe(true);
    armed.release();
    const [r, i] = await Promise.all([ret, intake]);
    expect(r.status).toBe(200);
    expect(i.status).toBe(401);
    expect(await k.count('select count(*) n from action_requests where integration_id = $1', [integ.id])).toBe(0);
    expect(await k.count('select count(*) n from idempotency_mappings where integration_id = $1', [integ.id])).toBe(0);
  });

  it('intake that holds shared L1 first commits its request; the retirement then waits and closes that request', async () => {
    const integ = await newIntegration();
    const ref = await h.ref('demo-requester', { integrationId: integ.id });
    const armed = bdb.arm({ kind: 'shared', before: 'commit', when: /idempotency_mappings/ });
    const intake = h.post(k.refundBody({ idempotency_key: k.newKey() }), { ref, key: integ.key });
    await armed.waitReached();
    const ret = retire(integ.id);
    expect(await waitExclusive(), 'the retirement must be waiting for L1').toBe(true);
    armed.release();
    const [i, r] = await Promise.all([intake, ret]);
    expect(i.status).toBe(200);
    expect(r.status).toBe(200);
    expect(r.json.denied_requests).toBe(1);
    expect(await reqStatus(i.json.request_id)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED' });
  });

  it('a matching retry racing the retirement: the retirement commits first, so the retry is refused with no receipt', async () => {
    const integ = await newIntegration();
    const done = await authorizedVia(integ);
    expect((await k.execute(done.requestId, done.ref, undefined, integ.key)).json.status).toBe('EXECUTED');
    const armed = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const ret = retire(integ.id);
    await armed.waitReached();
    const retry = h.post(done.body, { ref: done.ref, key: integ.key });
    expect(await waitShared()).toBe(true);
    armed.release();
    const [, rr] = await Promise.all([ret, retry]);
    expect(rr.status).toBe(401);
    expect(rr.text).not.toContain('receipt');
    expect(await k.refundRows(done.requestId)).toBe(1);
  });

  it('approval racing: retirement first invalidates the pending task, so the approval is refused; an approval that commits first is then invalidated by the retirement', async () => {
    // Retirement holds exclusive L1; the approval decision blocks behind it and then finds its task INVALIDATED.
    const a = await newIntegration();
    const s1 = await submitVia(a);
    const armed1 = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const ret1 = retire(a.id);
    await armed1.waitReached();
    const decision = approve(s1);
    expect(await waitShared()).toBe(true);
    armed1.release();
    const [, d1] = await Promise.all([ret1, decision]);
    expect(d1.status).not.toBe(200);
    expect(await reqStatus(s1.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect(await k.taskOf(s1.requestId)).toMatchObject({ status: 'INVALIDATED' });
    expect(await k.approvalOf(s1.requestId)).toBeUndefined();
    // The approval holds shared L1 first and commits; the retirement waits, then closes the now AUTHORIZED request and invalidates its approval.
    const b = await newIntegration();
    const s2 = await submitVia(b);
    const armed2 = bdb.arm({ kind: 'shared', before: 'commit', when: /approvals/ });
    const decision2 = approve(s2);
    await armed2.waitReached();
    const ret2 = retire(b.id);
    expect(await waitExclusive()).toBe(true);
    armed2.release();
    const [d2, r2] = await Promise.all([decision2, ret2]);
    expect(d2.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(await reqStatus(s2.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED', previous_status: 'AUTHORIZED' });
    expect(await k.approvalOf(s2.requestId)).toMatchObject({ status: 'INVALIDATED', invalidation_reason: 'LIFECYCLE' });
  });

  it('execution racing: the retirement committed first, so an execute that authenticated earlier is refused and no effect or receipt exists; an execute that commits first stands', async () => {
    const a = await newIntegration();
    const s1 = await authorizedVia(a);
    const armed1 = bdb.arm({ kind: 'exclusive', before: 'commit' });
    const ret1 = retire(a.id);
    await armed1.waitReached();
    const exec = k.execute(s1.requestId, s1.ref, undefined, a.key); // passes the pre-lock authentication
    expect(await waitShared()).toBe(true);
    armed1.release();
    const [, e1] = await Promise.all([ret1, exec]);
    expect(e1.status).toBe(401);
    expect(await k.refundRows(s1.requestId)).toBe(0);
    expect(await k.count('select count(*) n from execution_attempts where request_id = $1', [s1.requestId])).toBe(0);
    expect(await reqStatus(s1.requestId)).toMatchObject({ status: 'DENIED', primary_reason_code: 'INTEGRATION_RETIRED' });
    expect(await k.approvalOf(s1.requestId)).toMatchObject({ status: 'INVALIDATED' });
    // Execution holds shared L1 just before its commit; the retirement waits; the execute commits exactly once, and the retirement then leaves it alone.
    const b = await newIntegration();
    const s2 = await authorizedVia(b);
    const armed2 = bdb.arm({ kind: 'shared', before: 'commit', when: /refund_requests_demo/ });
    const exec2 = k.execute(s2.requestId, s2.ref, undefined, b.key);
    await armed2.waitReached();
    const ret2 = retire(b.id);
    expect(await waitExclusive()).toBe(true);
    armed2.release();
    const [e2, r2] = await Promise.all([exec2, ret2]);
    expect(e2.json).toMatchObject({ status: 'EXECUTED', replay: false });
    expect(r2.status).toBe(200);
    expect(r2.json.denied_requests).toBe(0);
    expect(await reqStatus(s2.requestId)).toMatchObject({ status: 'EXECUTED' });
    expect(await k.refundRows(s2.requestId)).toBe(1);
    expect((await k.approvalOf(s2.requestId))!.status).toBe('CONSUMED');
  });

  it('a status lookup whose credential stopped being valid before it answered returns nothing: the check is the last step, after the reads', async () => {
    const integ = await newIntegration();
    const done = await submitVia(integ);
    const ok = await lookupStatus(h.db, { integration: { id: integ.id, agentId: IDS.agent, keyHash: sha256Hex(integ.key) }, requesterRef: done.ref, by: { kind: 'id', id: done.requestId } });
    expect(ok.httpStatus).toBe(200);
    // The same lookup, as the gateway would have authenticated it, but the credential it presented has since been replaced.
    const stale = await lookupStatus(h.db, { integration: { id: integ.id, agentId: IDS.agent, keyHash: sha256Hex('a-key-that-was-replaced') }, requesterRef: done.ref, by: { kind: 'id', id: done.requestId } });
    expect(stale.httpStatus).toBe(401);
    expect(JSON.stringify(stale.body)).toBe('{"error":"unauthorized"}');
    expect(stale.audit).toMatchObject({ action: 'GATEWAY_AUTHENTICATION_FAILED', payload: { integration_id: integ.id } });
  });

  it('a credential revoked while a request is in flight is refused the same way (the credential, not only the status, is re-verified inside the transaction)', async () => {
    const integ = await newIntegration();
    const s = await authorizedVia(integ);
    const armed = opBdb.arm({ kind: 'exclusive', before: 'commit' });
    const rev = revokeIntegrationCredential(operator, { integrationId: integ.id, operatorId: OP, reason: 'race test' });
    await armed.waitReached();
    const exec = k.execute(s.requestId, s.ref, undefined, integ.key);
    expect(await waitShared()).toBe(true);
    armed.release();
    const [, e] = await Promise.all([rev, exec]);
    expect(e.status).toBe(401);
    expect(await k.refundRows(s.requestId)).toBe(0);
    expect((await reqStatus(s.requestId)).primary_reason_code).not.toBe('INTEGRATION_RETIRED'); // and never uses the retirement closure reason
    expect(await reqStatus(s.requestId)).toMatchObject({ status: 'AUTHORIZED' }); // revocation closes nothing: the same integration can be re-credentialed
  });
});
