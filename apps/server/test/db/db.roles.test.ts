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

  it('the application role cannot read the HR fixture at all, and holds no privilege on credentials, accounts or system state', async () => {
    await as('pgg_app', async (c) => {
      expect(await codeOf(c.query('select * from hr_records_demo'))).toBe('42501');
      expect(await codeOf(c.query('insert into hr_records_demo values ($1,$2,$3,$4)', ['EMP-X', 'x', 'x', 'x']))).toBe('42501');
      // Never granted, in any slice: writes to accounts, integrations (key hashes) and system_state.
      expect(await codeOf(c.query(`update accounts set roles = '{}'`))).toBe('42501');
      expect(await codeOf(c.query(`insert into accounts (id, username, display_name, password_hash) values (gen_random_uuid(), 'x', 'x', 'x')`))).toBe('42501');
      expect(await codeOf(c.query(`update integrations set key_hash = 'x'`))).toBe('42501');
      expect(await codeOf(c.query(`insert into integrations (id, name, description, agent_id, key_hash) values (gen_random_uuid(), 'x', 'x', gen_random_uuid(), 'x')`))).toBe('42501');
      expect(await codeOf(c.query(`update system_state set mode = 'MAINTENANCE'`))).toBe('42501');
      expect(await codeOf(c.query('delete from agents'))).toBe('42501');
      expect(await codeOf(c.query('delete from permissions'))).toBe('42501');
    });
  });

  it('R2.3: the application role can register integration metadata and retire, but can never write a credential hash; the operator can only set or clear it', async () => {
    await as('pgg_app', async (c) => {
      const cols = async (role: string, p: string) =>
        (await c.query(`select column_name from information_schema.columns where table_schema = 'pgg' and table_name = 'integrations' and has_column_privilege($1, 'pgg.integrations', column_name, $2) order by 1`, [role, p])).rows.map((r) => r.column_name as string);
      expect(await cols('pgg_app', 'UPDATE')).toEqual(['status']);
      expect(await cols('pgg_app', 'INSERT')).not.toContain('key_hash');
      expect(await cols('pgg_operator', 'UPDATE')).toEqual(['key_hash']);
      expect(await cols('pgg_operator', 'INSERT')).toContain('key_hash'); // the seed
      for (const role of ['pgg_app', 'pgg_operator']) expect((await c.query(`select has_table_privilege($1, 'pgg.integrations', 'DELETE') as ok`, [role])).rows[0].ok, `${role} DELETE`).toBe(false);
    });
  });
  it('S3 grants are column-level: only the listed columns are updatable, and identifiers and bound fields never are', async () => {
    await as('pgg_app', async (c) => {
      const cols = async (table: string, privilege: string) =>
        (await c.query(`select column_name from information_schema.columns where table_schema = 'pgg' and table_name = $1 and has_column_privilege('pgg_app', 'pgg.' || $1, column_name, $2) order by 1`, [table, privilege]))
          .rows.map((r) => r.column_name as string);
      expect(await cols('agents', 'UPDATE')).toEqual(['approved_purpose', 'description', 'environment', 'name', 'owner_account_id', 'status', 'use_case_id', 'version']);
      expect(await cols('use_cases', 'UPDATE')).toEqual(['deployment_environment', 'description', 'intended_purpose', 'name', 'risk_tier', 'status', 'version']);
      expect(await cols('use_case_owners', 'UPDATE')).toEqual(['account_id']);
      expect(await cols('permissions', 'UPDATE')).toEqual(['allowed_fields', 'environment', 'operation', 'purpose', 'resource_versions', 'status', 'valid_from', 'valid_until']);
      expect(await cols('suspensions', 'UPDATE')).toEqual(['resume_reason', 'resumed_at', 'resumed_by']);
      expect(await cols('risk_tier_proposals', 'UPDATE')).toEqual(['decided_at', 'decided_by_account', 'status']);
      for (const t of ['agents', 'use_cases', 'permissions', 'policy_rules', 'vendors', 'models', 'datasets', 'tools']) {
        expect(await cols(t, 'UPDATE'), `${t} id`).not.toContain(t === 'policy_rules' ? 'rule_id' : 'id');
      }
      // Table-level privileges that must not exist.
      const priv = async (table: string, p: string) => (await c.query('select has_table_privilege($1, $2) as ok', [`pgg.${table}`, p])).rows[0].ok as boolean;
      for (const t of ['suspensions', 'risk_tier_proposals', 'suspension_requests', 'config_versions', 'policy_versions']) {
        expect(await priv(t, 'DELETE'), `${t} DELETE`).toBe(false);
        expect(await priv(t, 'TRUNCATE'), `${t} TRUNCATE`).toBe(false);
      }
      for (const t of ['config_versions', 'policy_versions']) expect(await priv(t, 'UPDATE'), `${t} UPDATE`).toBe(false);
      expect(await priv('agents', 'DELETE')).toBe(false);
      expect(await priv('audit_events', 'UPDATE')).toBe(false);
    });
  });

  it('even where a grant exists, a governance-table write without the exclusive governance lock is refused by the guard trigger (PGG02)', async () => {
    await as('pgg_app', async (c) => {
      expect(await codeOf(c.query(`update permissions set status = 'REVOKED'`))).toBe('PGG02');
      expect(await codeOf(c.query(`update policy_rules set documentation = 'x'`))).toBe('PGG02');
      expect(await codeOf(c.query(`delete from policy_rules`))).toBe('PGG02');
      expect(await codeOf(c.query(`update agents set status = 'SUSPENDED'`))).toBe('PGG02');
      // A SHARED governance lock is not enough.
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock_shared(5201)');
      expect(await codeOf(c.query(`update permissions set status = 'REVOKED'`))).toBe('PGG02');
      await c.query('ROLLBACK');
    });
  });

  it('with the exclusive lock held, a listed column updates but an unlisted column is still refused by privilege (42501)', async () => {
    await as('pgg_app', async (c) => {
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      expect(await codeOf(c.query(`update agents set status = status`))).toBe('ok');
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      expect(await codeOf(c.query(`update agents set id = id`))).toBe('42501');
      await c.query('ROLLBACK');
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
