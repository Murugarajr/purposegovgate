import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { TEST_DB_NAME, assertTestDatabaseName, loadClusterEnv } from './test-target';

loadClusterEnv();

async function as<T>(role: 'pgg_app' | 'pgg_operator' | 'pgg_owner', fn: (c: pg.Client) => Promise<T>): Promise<T> {
  assertTestDatabaseName(TEST_DB_NAME);
  const c = new pg.Client({ connectionString: dbUrl(role, TEST_DB_NAME) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const codeOf = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');

describe('db.roles least privilege', () => {
  let owner: pg.Client;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await owner.connect();
  });
  afterAll(async () => owner.end());

  it('app and operator roles are not superusers and cannot create databases or roles', async () => {
    const r = await owner.query(`select rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin from pg_roles where rolname in ('pgg_app','pgg_operator') order by 1`);
    expect(r.rows).toEqual([
      { rolname: 'pgg_app', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true },
      { rolname: 'pgg_operator', rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolcanlogin: true },
    ]);
  });

  it('role defaults: search_path, READ COMMITTED and idle-in-transaction timeout are visible in pg_db_role_setting', async () => {
    const r = await owner.query(
      `select r.rolname, s.setconfig from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname in ('pgg_app','pgg_operator')`,
    );
    for (const row of r.rows) {
      const cfg: string[] = row.setconfig;
      expect(cfg).toContain('search_path=pgg');
      expect(cfg).toContain('default_transaction_isolation=read committed');
      expect(cfg).toContain('idle_in_transaction_session_timeout=10s');
    }
    expect(r.rows).toHaveLength(2);
  });

  it('the application role cannot run DDL', async () => {
    await as('pgg_app', async (c) => {
      expect(await codeOf(c.query('create table pgg.sneaky (id int)'))).toBe('42501');
      expect(await codeOf(c.query('drop table pgg.accounts'))).toBe('42501');
      expect(await codeOf(c.query('create table public.sneaky (id int)'))).toBe('42501');
    });
  });

  it('the application role cannot modify governance tables or read the HR fixture at all', async () => {
    await as('pgg_app', async (c) => {
      expect(await codeOf(c.query(`insert into vendors (id, name, description, owner_account_id) values (gen_random_uuid(), 'x', 'x', gen_random_uuid())`))).toBe('42501');
      expect(await codeOf(c.query('update permissions set status = $1', ['REVOKED']))).toBe('42501');
      expect(await codeOf(c.query('delete from policy_rules'))).toBe('42501');
      expect(await codeOf(c.query('select * from hr_records_demo'))).toBe('42501');
      expect(await codeOf(c.query('insert into hr_records_demo values ($1,$2,$3,$4)', ['EMP-X', 'x', 'x', 'x']))).toBe('42501');
    });
  });

  it('the application role has only INSERT and SELECT on audit_events and decisions', async () => {
    await as('pgg_app', async (c) => {
      for (const t of ['audit_events', 'decisions']) {
        expect(await codeOf(c.query(`update ${t} set ${t === 'audit_events' ? 'actor_id' : 'policy_version'} = 'x'`))).toBe('42501');
        expect(await codeOf(c.query(`delete from ${t}`))).toBe('42501');
        expect(await codeOf(c.query(`truncate ${t}`))).toBe('42501');
      }
      expect(await codeOf(c.query('select count(*) from audit_events'))).toBe('ok');
    });
  });

  it('the operator role can seed but cannot read the HR fixture or touch requests', async () => {
    await as('pgg_operator', async (c) => {
      expect(await codeOf(c.query('select * from hr_records_demo'))).toBe('42501');
      expect(await codeOf(c.query('select * from action_requests'))).toBe('42501');
      expect(await codeOf(c.query('update audit_events set actor_id = $1', ['x']))).toBe('42501');
    });
  });

  it('the application role cannot read the migration ledger', async () => {
    await as('pgg_app', async (c) => {
      expect(await codeOf(c.query('select * from schema_migrations'))).toBe('42501');
    });
  });
});
