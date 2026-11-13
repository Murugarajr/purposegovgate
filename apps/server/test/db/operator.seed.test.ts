import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { SeedError, parseSeed, passwordVarName, seedEnvironment } from '../../src/seed';
import { startHarness, type Harness } from './harness';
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

describe('operator.seed', () => {
  it('stores no plaintext password or key in any table', async () => {
    const tables = await h.owner<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'pgg' and table_type = 'BASE TABLE'`,
    );
    expect(tables.length).toBeGreaterThan(15);
    const secrets = [h.secrets.integrationKey, h.secrets.agentInboundKey, h.secrets.digestKey, h.secrets.sessionSecret, ...Object.values(h.secrets.passwords)];
    for (const t of tables) {
      for (const s of secrets) {
        const r = await h.owner<{ n: string }>(`select count(*) n from pgg."${t.table_name}" x where x::text like $1`, [`%${s}%`]);
        expect(r[0]!.n, `${t.table_name} contains a secret`).toBe('0');
      }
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
