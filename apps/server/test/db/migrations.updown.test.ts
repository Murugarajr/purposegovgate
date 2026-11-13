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

describe('migrations.updown', () => {
  it('has a down file for every up file, in order', () => {
    const m = readMigrations(MIGRATIONS_DIR);
    expect(m.map((x) => x.version)).toEqual(['0001_roles', '0002_core_schema', '0003_approvals_execution']);
    expect(m.every((x) => x.down.trim().length > 0)).toBe(true);
  });

  it('runs up, down and up again cleanly', async () => {
    expect(await migrateUp(opts())).toEqual(['0001_roles', '0002_core_schema', '0003_approvals_execution']);
    const afterUp = await tableCount();
    expect(afterUp).toBeGreaterThan(20);
    expect((await migrationStatus(opts())).pending).toEqual([]);

    expect(await migrateDown(opts(), { all: true })).toEqual(['0003_approvals_execution', '0002_core_schema', '0001_roles']);
    expect(await tableCount()).toBe(0);
    expect((await migrationStatus(opts())).applied).toEqual([]);

    expect(await migrateUp(opts())).toEqual(['0001_roles', '0002_core_schema', '0003_approvals_execution']);
    expect(await tableCount()).toBe(afterUp);
  });

  it('is a no-op when already up to date', async () => {
    expect(await migrateUp(opts())).toEqual([]);
  });

  it('reverts one migration at a time', async () => {
    expect(await migrateDown(opts(), { all: false })).toEqual(['0003_approvals_execution']);
    expect((await migrationStatus(opts())).pending).toEqual(['0003_approvals_execution']);
    await migrateUp(opts());
  });
});
