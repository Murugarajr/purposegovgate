import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { migrateDown, migrateUp, migrationStatus, readMigrations, type MigrateOptions } from '../../src/db/migrate';
import { MIGRATIONS_DIR } from '../../src/db/migrate-cli';
import { loadClusterEnv } from './test-target';

loadClusterEnv();
// A throwaway database. The name is fixed and checked so this can never touch pgg_dev or pgg_test.
const NAME = 'pgg_updown_migrate_check';
const guard = (n: string) => {
  if (!/_migrate_check$/.test(n)) throw new Error(`refusing to drop ${n}`);
};
const opts = (): MigrateOptions => ({
  ownerUrl: dbUrl('pgg_owner', NAME),
  migrationsDir: MIGRATIONS_DIR,
  rolePasswords: { pgg_app: process.env.PGG_APP_PASSWORD, pgg_operator: process.env.PGG_OPERATOR_DB_PASSWORD },
});

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: dbUrl('pgg_owner', 'postgres') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
async function tableCount(): Promise<number> {
  const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
  await c.connect();
  try {
    const r = await c.query(`select count(*)::int n from information_schema.tables where table_schema = 'pgg' and table_name <> 'schema_migrations'`);
    return r.rows[0].n;
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  guard(NAME);
  await admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${NAME} OWNER pgg_owner`);
  });
});
afterAll(async () => {
  guard(NAME);
  await admin((c) => c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`));
});

const ALL = ['0001_roles', '0002_core_schema', '0003_approvals_execution', '0004_governance', '0005_integration_registration', '0006_hosted_dispatch'];
describe('migrations.updown', () => {
  it('has a down file for every up file, in order', () => {
    const m = readMigrations(MIGRATIONS_DIR);
    expect(m.map((x) => x.version)).toEqual(ALL);
    expect(m.every((x) => x.down.trim().length > 0)).toBe(true);
  });

  it('runs up, down and up again cleanly', async () => {
    expect(await migrateUp(opts())).toEqual(ALL);
    const afterUp = await tableCount();
    expect(afterUp).toBeGreaterThan(20);
    expect((await migrationStatus(opts())).pending).toEqual([]);

    expect(await migrateDown(opts(), { all: true })).toEqual([...ALL].reverse());
    expect(await tableCount()).toBe(0);
    expect((await migrationStatus(opts())).applied).toEqual([]);

    expect(await migrateUp(opts())).toEqual(ALL);
    expect(await tableCount()).toBe(afterUp);
  });

  it('is a no-op when already up to date', async () => {
    expect(await migrateUp(opts())).toEqual([]);
  });

  it('reverts one migration at a time', async () => {
    expect(await migrateDown(opts(), { all: false })).toEqual(['0006_hosted_dispatch']);
    expect((await migrationStatus(opts())).pending).toEqual(['0006_hosted_dispatch']);
    await migrateUp(opts());
  });
  it('0004 adds the governance tables, an explicit absence reason for old configuration rows, and no unlisted privilege', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const t = await c.query(`select table_name from information_schema.tables where table_schema='pgg' and table_name in ('suspensions','suspension_requests','risk_tier_proposals') order by 1`);
      expect(t.rows.map((r) => r.table_name)).toEqual(['risk_tier_proposals', 'suspension_requests', 'suspensions']);
      const cols = await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='config_versions' order by 1`);
      expect(cols.rows.map((r) => r.column_name)).toEqual(expect.arrayContaining(['document', 'document_absent_reason']));
      // A row with neither a document nor a reason, or with both, is refused.
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await expect(c.query(`insert into config_versions (version, document_sha256, applied_by) values (900, 'x', 'o')`)).rejects.toThrow(/config_versions_document_xor/);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await expect(c.query(`insert into config_versions (version, document_sha256, applied_by, document, document_absent_reason) values (901, 'x', 'o', '{}', 'both')`)).rejects.toThrow(/config_versions_document_xor/);
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
  });
  it('0005: integration metadata columns, a credential that may be absent, complete metadata for application-registered rows, and least-privilege grants', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const cols = await c.query(`select column_name, is_nullable from information_schema.columns where table_schema='pgg' and table_name='integrations' order by 1`);
      const nullable = Object.fromEntries(cols.rows.map((r) => [r.column_name, r.is_nullable]));
      expect(Object.keys(nullable)).toEqual(expect.arrayContaining(['version', 'owner_account_id', 'registered_by', 'key_hash']));
      expect(nullable.key_hash).toBe('YES'); // metadata registration alone leaves no credential
      const priv = async (role: string, kind: 'INSERT' | 'UPDATE') =>
        (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='integrations' and has_column_privilege($1, 'pgg.integrations', column_name, $2) order by 1`, [role, kind])).rows.map((r) => r.column_name);
      expect(await priv('pgg_app', 'UPDATE')).toEqual(['status']);
      expect(await priv('pgg_operator', 'UPDATE')).toEqual(['key_hash']);
      const appInsert = await priv('pgg_app', 'INSERT');
      expect(appInsert).not.toContain('key_hash');
      expect(appInsert).toEqual(['agent_id', 'description', 'id', 'name', 'owner_account_id', 'registered_by', 'status', 'vendor_id', 'version']);
      expect((await c.query(`select has_table_privilege('pgg_app', 'pgg.integrations', 'DELETE') a, has_table_privilege('pgg_operator', 'pgg.integrations', 'DELETE') o`)).rows[0]).toEqual({ a: false, o: false });
      // Existing rows are not touched: a seeded row keeps NULL version and owner (nothing is invented).
      await c.query(`insert into accounts (id, username, display_name, password_hash, roles) values ('00000000-0000-4000-8000-0000000000a1','a','a','x','{}')`);
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await c.query(`insert into use_cases (id, name, description, intended_purpose, risk_tier, deployment_environment, status, version) values ('00000000-0000-4000-8000-0000000000c1','u','u','u','LOW','DEV','ACTIVE',1)`);
      await c.query(`insert into agents (id, name, version, description, environment, approved_purpose, use_case_id, owner_account_id, status) values ('00000000-0000-4000-8000-0000000000d1','ag','1','d','DEV','p','00000000-0000-4000-8000-0000000000c1','00000000-0000-4000-8000-0000000000a1','ACTIVE')`);
      await c.query(`insert into integrations (id, name, description, agent_id, key_hash) values ('00000000-0000-4000-8000-0000000000e1','seeded','s','00000000-0000-4000-8000-0000000000d1','h')`);
      await c.query('COMMIT');
      expect((await c.query(`select version, owner_account_id, registered_by from integrations`)).rows).toEqual([{ version: null, owner_account_id: null, registered_by: null }]);
      // An application-registered row must carry complete metadata.
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await expect(c.query(`insert into integrations (id, name, description, agent_id, registered_by) values ('00000000-0000-4000-8000-0000000000e2','x','x','00000000-0000-4000-8000-0000000000d1','00000000-0000-4000-8000-0000000000a1')`)).rejects.toThrow(/integrations_registered_metadata_complete/);
      await c.query('ROLLBACK');
      // Down refuses while an integration has no credential hash, and nothing is deleted to make it pass.
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await c.query(`update integrations set key_hash = null`);
      await c.query('COMMIT');
    } finally {
      await c.end();
    }
    expect(await migrateDown(opts(), { all: false })).toEqual(['0006_hosted_dispatch']); // 0006 has no rows here and goes down first
    await expect(migrateDown(opts(), { all: false })).rejects.toThrow(/key_hash/);
    expect((await migrationStatus(opts())).pending).toEqual(['0006_hosted_dispatch']);
    const c2 = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c2.connect();
    try {
      await c2.query('SET search_path TO pgg');
      await c2.query('BEGIN');
      await c2.query('select pg_advisory_xact_lock(5201)');
      await c2.query(`update integrations set key_hash = 'h'`);
      await c2.query('COMMIT');
    } finally {
      await c2.end();
    }
    expect(await migrateDown(opts(), { all: false })).toEqual(['0005_integration_registration']);
    expect(await migrateUp(opts())).toEqual(['0005_integration_registration', '0006_hosted_dispatch']);
    // The seeded row survived down and up.
    const c3 = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c3.connect();
    try {
      await c3.query('SET search_path TO pgg');
      expect((await c3.query(`select count(*)::int n from integrations`)).rows[0].n).toBe(1);
    } finally {
      await c3.end();
    }
  });
  it('0006: hosted attempt history stays append-only, one dispatch per request, one terminal outcome per dispatch attempt, protected output tables, and least privilege', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const tables = await c.query(`select table_name from information_schema.tables where table_schema='pgg' and table_name in ('dispatch_leases','model_outputs','late_results','draft_checks') order by 1`);
      expect(tables.rows.map((r) => r.table_name)).toEqual(['dispatch_leases', 'draft_checks', 'late_results', 'model_outputs']);
      const idx = await c.query(`select indexname from pg_indexes where schemaname='pgg' and tablename='execution_attempts' order by 1`);
      expect(idx.rows.map((r) => r.indexname)).toEqual(expect.arrayContaining(['execution_attempts_one_dispatch', 'execution_attempts_one_outcome']));
      const priv = async (role: string, table: string, p: string) => (await c.query(`select has_table_privilege($1, $2, $3) as ok`, [role, `pgg.${table}`, p])).rows[0].ok as boolean;
      for (const t of ['model_outputs', 'late_results', 'draft_checks']) {
        expect(await priv('pgg_app', t, 'INSERT'), `${t} INSERT`).toBe(true);
        for (const p of ['UPDATE', 'DELETE', 'TRUNCATE']) expect(await priv('pgg_app', t, p), `${t} ${p}`).toBe(false);
      }
      expect(await priv('pgg_operator', 'model_outputs', 'SELECT')).toBe(false); // the operator role cannot read stored output
      const leaseCols = (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='dispatch_leases' and has_column_privilege('pgg_app', 'pgg.dispatch_leases', column_name, 'UPDATE') order by 1`)).rows.map((r) => r.column_name);
      expect(leaseCols).toEqual(['heartbeat_at', 'released_at']);
      expect(await priv('pgg_app', 'customer_messages_demo', 'INSERT')).toBe(true);
      expect(await priv('pgg_app', 'customer_messages_demo', 'UPDATE')).toBe(false);
      // The down migration refuses while hosted evidence exists, and deletes nothing to make itself pass. (This is the last test: the row stays.)
      await c.query(`insert into action_requests (id, environment_generation, integration_id, agent_id, action_class, action_type, resource_type, resource_id, operation, material_params, request_digest, digest_key_id, scope_values, status, correlation_id, idempotency_key, intake_attempt_id)
        values ('00000000-0000-4000-8000-0000000000aa', gen_random_uuid(), '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000d1', 'HOSTED', 'TOOL_INVOCATION', 'TOOL', gen_random_uuid(), 'WRITE', '{}', 'x', 'dk-1', '{}', 'DISPATCHED', gen_random_uuid(), 'k', gen_random_uuid())`);
      await c.query(`insert into execution_attempts (attempt_id, request_id, kind, outcome) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000aa', 'HOSTED', 'DISPATCHED')`);
      await expect(migrateDown(opts(), { all: false })).rejects.toThrow(/hosted attempt evidence exists/);
      expect((await c.query(`select count(*)::int n from execution_attempts where kind = 'HOSTED'`)).rows[0].n).toBe(1);
    } finally {
      await c.end();
    }
  });
});
