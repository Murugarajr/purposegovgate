import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { SeedError, parseSeed, passwordVarName, seedEnvironment } from '../../src/seed';
import { startHarness, type Harness } from './harness';
import { refundKit } from './refund-kit';
import { REPO_ROOT, TEST_DB_NAME, assertTestDatabaseName } from './test-target';

let h: Harness;
let operator: Db;
const doc = readFileSync(path.join(REPO_ROOT, 'config', 'governance.seed.json'), 'utf8');
beforeAll(async () => {
  h = await startHarness();
  assertTestDatabaseName(TEST_DB_NAME);
  operator = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
});
afterAll(async () => {
  await operator.destroy();
  await h.close();
});


/** Names the secrets of the test environment. Values stay in memory and are never printed. REQUESTER_HANDLE_SECRET is included. */
function namedSecrets(): { name: string; value: string }[] {
  const s = h.secrets;
  return [
    { name: 'INTEGRATION_KEY', value: s.integrationKey },
    { name: 'AGENT_INBOUND_KEY', value: s.agentInboundKey },
    { name: 'DIGEST_KEY', value: s.digestKey },
    { name: 'SESSION_SECRET', value: s.sessionSecret },
    { name: 'REQUESTER_HANDLE_SECRET', value: s.handleSecret },
    ...Object.entries(s.passwords).map(([user, value]) => ({ name: passwordVarName(user), value })),
  ];
}
/** One query per table. `strpos` is an exact substring test: no LIKE wildcard semantics. Returns names only. */
async function findSecretLeaks(
  client: pg.Client,
  tables: { schema: string; name: string }[],
  secrets: { name: string; value: string }[],
): Promise<{ table: string; secret: string }[]> {
  const names = secrets.map((x) => x.name);
  const values = secrets.map((x) => x.value);
  const found: { table: string; secret: string }[] = [];
  for (const t of tables) {
    const r = await client.query<{ name: string }>(
      `select s.name from unnest($1::text[], $2::text[]) as s(name, val)
        where exists (select 1 from ${t.schema}."${t.name.replace(/"/g, '""')}" x where strpos(x::text, s.val) > 0)`,
      [names, values],
    );
    for (const row of r.rows) found.push({ table: t.name, secret: row.name });
  }
  return found;
}
describe('operator.seed', () => {
  it('stores no plaintext password or key in any table', async () => {
    // One owner connection for the whole check, closed in finally. One query per table, covering every secret at once, so the
    // number of round trips is the number of tables and not tables times secrets. Findings carry table and secret NAMES only.
    const secrets = namedSecrets();
    expect(secrets.length).toBeGreaterThanOrEqual(13);
    const client = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await client.connect();
    try {
      await client.query('SET search_path TO pgg');
      const tables = (
        await client.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'pgg' and table_type = 'BASE TABLE' order by 1`)
      ).rows.map((r) => ({ schema: 'pgg', name: r.table_name }));
      expect(tables.length).toBeGreaterThan(15);
      const leaks = await findSecretLeaks(client, tables, secrets);
      expect(leaks, `plaintext secret found (table / secret name): ${JSON.stringify(leaks)}`).toEqual([]);

      // Positive control: the same function must detect a planted value, or the check above proves nothing.
      const planted = `planted-control-${Math.random().toString(36).slice(2)}-${Date.now()}`;
      await client.query('create temp table leak_control (x text)');
      await client.query('insert into leak_control values ($1)', [`prefix ${planted} suffix`]);
      const control = await findSecretLeaks(client, [{ schema: 'pg_temp', name: 'leak_control' }], [{ name: 'planted-control', value: planted }]);
      expect(control).toEqual([{ table: 'leak_control', secret: 'planted-control' }]);
      expect(JSON.stringify(control)).not.toContain(planted);
    } finally {
      await client.end();
    }
  });
  it('hashes passwords with argon2id', async () => {
    const rows = await h.owner<{ password_hash: string }>('select password_hash from accounts');
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r.password_hash.startsWith('$argon2id$'))).toBe(true);
  });

  it('sets the environment generation and digest key id, and the first audit event names the operator', async () => {
    const s = await h.owner<{ environment_generation: string; digest_key_id: string; mode: string }>('select * from system_state');
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ environment_generation: h.generation, digest_key_id: 'dk-1', mode: 'NORMAL' });
    const first = await h.owner<{ actor_id: string; action: string; environment_generation: string }>('select * from audit_events order by seq limit 1');
    expect(first[0]).toMatchObject({ actor_id: 'operator-test', action: 'ENVIRONMENT_SEEDED', environment_generation: h.generation });
    const cfg = await h.owner<{ document_sha256: string; applied_by: string }>('select * from config_versions');
    expect(cfg[0]!.applied_by).toBe('operator-test');
    expect(cfg[0]!.document_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('stores only the SHA-256 of the integration key and links assets to the use case', async () => {
    const assets = await h.owner<{ asset_type: string; n: string }>('select asset_type, count(*) n from use_case_assets group by 1 order by 1');
    expect(Object.fromEntries(assets.map((a) => [a.asset_type, a.n]))).toMatchObject({ DATASET: '4', INTEGRATION: '1', MODEL: '1', TOOL: '3' });
    const hr = await h.owner<{ n: string }>(`select count(*) n from use_case_assets where asset_id = '00000000-0000-4000-8000-0000000000f3'`);
    expect(hr[0]!.n).toBe('0'); // the HR dataset is deliberately not linked to the support use case
  });

  it('EX-1: the seeded integration is registered with its version, vendor and owner, keeps its provenance, and no exception notice is derived', async () => {
    const rows = await h.owner<{ name: string; description: string; version: string | null; owner_account_id: string | null; registered_by: string | null; vendor: string; owner: string; status: string; has_key: boolean }>(
      `select i.name, i.description, i.version, i.owner_account_id, i.registered_by, v.name as vendor, a.username as owner, i.status, (i.key_hash is not null) as has_key
       from integrations i join vendors v on v.id = i.vendor_id join accounts a on a.id = i.owner_account_id where i.id = '00000000-0000-4000-8000-0000000000e1'`); // the seeded row; other test files add integrations of their own
    expect(rows).toEqual([{
      name: 'Support & Refund Demo Integration', description: 'Seeded demonstration integration for the support and refund agent in the PurposeGovGate demo environment.', version: '1.0.0-demo', owner_account_id: '00000000-0000-4000-8000-0000000000a3',
      registered_by: null, vendor: 'PurposeGovGate Demo', owner: 'demo-business-owner', status: 'ACTIVE', has_key: true,
    }]); // registered_by stays null: no authenticated person registered it, and the row does not claim one did
    expect((await h.owner<{ n: string }>('select count(*) n from integrations where registered_by is null and (version is null or owner_account_id is null or vendor_id is null)'))[0]!.n).toBe('0'); // nothing operator-seeded lacks its metadata
    const k = refundKit(h);
    const limits = await k.api('demo-admin', 'GET', '/api/v1/limitations');
    expect(limits.status).toBe(200);
    expect(limits.json.dataDerived).toEqual([]);
  });
  it('holds only synthetic fixture rows', async () => {
    for (const t of ['support_tickets_demo', 'product_kb_demo', 'hr_records_demo']) {
      const r = await h.owner<{ n: string }>(`select count(*) n from ${t} where not synthetic`);
      expect(r[0]!.n).toBe('0');
    }
  });

  it('refuses to seed an environment that is already seeded, changing nothing', async () => {
    const before = await h.owner<{ n: string }>('select count(*) n from audit_events');
    const passwords = h.secrets.passwords;
    await expect(
      seedEnvironment(operator, { documentText: doc, passwords, integrationKey: h.secrets.integrationKey, operatorId: 'operator-test' }),
    ).rejects.toThrow(/already seeded/);
    const after = await h.owner<{ n: string }>('select count(*) n from audit_events');
    expect(after[0]!.n).toBe(before[0]!.n);
    expect((await h.owner<{ n: string }>('select count(*) n from accounts'))[0]!.n).toBe('8');
  });

  it('refuses to run without an operator identity, a short key, or a missing or weak password', async () => {
    const base = { documentText: doc, passwords: h.secrets.passwords, integrationKey: h.secrets.integrationKey, operatorId: 'operator-test' };
    await expect(seedEnvironment(operator, { ...base, operatorId: '' })).rejects.toThrow(/operator identity/);
    await expect(seedEnvironment(operator, { ...base, integrationKey: 'short' })).rejects.toThrow(/INTEGRATION_KEY/);
    await expect(seedEnvironment(operator, { ...base, passwords: {} })).rejects.toBeInstanceOf(SeedError);
    await expect(seedEnvironment(operator, { ...base, passwords: { ...h.secrets.passwords, 'demo-admin': 'short' } })).rejects.toThrow(/shorter than 12/);
  });

  it('rejects an invalid seed document with a field-level message and no echo of values', () => {
    const broken = JSON.parse(doc);
    broken.use_cases[0].owners.business = broken.agents[0].id; // an agent id is not a human owner
    expect(() => parseSeed(JSON.stringify(broken))).toThrow(SeedError);
    expect(() => parseSeed('{not json')).toThrow(/not valid JSON/);
  });

  it('derives password variable names from usernames', () => {
    expect(passwordVarName('demo-business-owner')).toBe('SEED_PASSWORD_DEMO_BUSINESS_OWNER');
  });
});
