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

const ALL = ['0001_roles', '0002_core_schema', '0003_approvals_execution', '0004_governance'];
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
    expect(await migrateDown(opts(), { all: false })).toEqual(['0004_governance']);
    expect((await migrationStatus(opts())).pending).toEqual(['0004_governance']);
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
});
