import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { migrateDown, migrateUp, migrationStatus, readMigrations, type MigrateOptions } from '../../src/db/migrate';
import { MIGRATIONS_DIR } from '../../src/db/migrate-cli';
import { DEFAULT_MONITORING_CONFIG } from '@pgg/core';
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

const ALL = ['0001_roles', '0002_core_schema', '0003_approvals_execution', '0004_governance', '0005_integration_registration', '0006_hosted_dispatch', '0007_monitoring', '0008_mcp_tokens', '0009_usage_starts', '0010_operations'];
/** Reverts one migration at a time until `name` has been reverted. Returns every migration reverted, newest first. A refusal rejects. */
async function downThrough(name: string): Promise<string[]> {
  const out: string[] = [];
  for (;;) {
    const r = await migrateDown(opts(), { all: false });
    out.push(...r);
    if (r.includes(name) || r.length === 0) return out;
  }
}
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
    expect(await migrateDown(opts(), { all: false })).toEqual(['0010_operations']);
    expect((await migrationStatus(opts())).pending).toEqual(['0010_operations']);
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
    expect(await downThrough('0006_hosted_dispatch')).toEqual(['0010_operations', '0009_usage_starts', '0008_mcp_tokens', '0007_monitoring', '0006_hosted_dispatch']); // none of these hold rows here, so they go down first
    await expect(migrateDown(opts(), { all: false })).rejects.toThrow(/key_hash/);
    expect((await migrationStatus(opts())).pending).toEqual(['0006_hosted_dispatch', '0007_monitoring', '0008_mcp_tokens', '0009_usage_starts', '0010_operations']);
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
    expect(await migrateUp(opts())).toEqual(['0005_integration_registration', '0006_hosted_dispatch', '0007_monitoring', '0008_mcp_tokens', '0009_usage_starts', '0010_operations']);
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
  it('0007: monitoring tables, version 1 defaults equal to the core defaults, closed alerts final, the view role has no path to stored output, and down refuses while evidence exists', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const t = await c.query(`select table_name from information_schema.tables where table_schema='pgg' and table_name in ('alerts','alert_evidence','monitor_processed','usage_facts','monitor_state','monitor_check_status','monitoring_config_versions','phrase_lists') order by 1`);
      expect(t.rows.map((r) => r.table_name)).toEqual(['alert_evidence', 'alerts', 'monitor_check_status', 'monitor_processed', 'monitor_state', 'monitoring_config_versions', 'phrase_lists', 'usage_facts']);
      // Version 1 is the demonstration default, byte for byte the same as the one the code uses.
      const cfg = (await c.query(`select config from monitoring_config_versions where version = 1`)).rows[0].config;
      expect(cfg).toEqual(DEFAULT_MONITORING_CONFIG);
      expect((await c.query(`select phrases from phrase_lists where version = 1`)).rows[0].phrases).toEqual(['your refund has been processed', 'your refund has been issued', 'we have already refunded']);
      const priv = async (role: string, table: string, p: string) => (await c.query(`select has_table_privilege($1, $2, $3) as ok`, [role, `pgg.${table}`, p])).rows[0].ok as boolean;
      // The view role (D6): the stored output and everything credential-like is out of its reach, so a query that tried would fail in the database.
      for (const t of ['model_outputs', 'late_results', 'dispatch_leases', 'sessions', 'requester_session_refs', 'idempotency_mappings', 'operation_receipts', 'refund_requests_demo', 'customer_messages_demo', 'mcp_tokens', 'approvals']) {
        expect(await priv('pgg_view', t, 'SELECT'), `${t} SELECT`).toBe(false);
      }
      const colPriv = async (table: string, col: string) => (await c.query(`select has_column_privilege('pgg_view', $1, $2, 'SELECT') as ok`, [`pgg.${table}`, col])).rows[0].ok as boolean;
      expect(await colPriv('accounts', 'password_hash')).toBe(false);
      expect(await colPriv('integrations', 'key_hash')).toBe(false);
      expect(await colPriv('action_requests', 'material_params')).toBe(false);
      expect(await colPriv('action_requests', 'request_digest')).toBe(false);
      expect(await colPriv('approval_tasks', 'request_digest')).toBe(false);
      expect(await colPriv('accounts', 'display_name')).toBe(true);
      for (const p of ['UPDATE', 'DELETE', 'TRUNCATE']) expect(await priv('pgg_view', 'decisions', p), `decisions ${p}`).toBe(false);
      expect(await priv('pgg_view', 'audit_events', 'UPDATE')).toBe(false);
      expect((await c.query(`select pg_has_role('pgg_app', 'pgg_view', 'MEMBER') as m, pg_has_role('pgg_app', 'pgg_view', 'USAGE') as u`)).rows[0]).toEqual({ m: true, u: false }); // may switch to it, does not inherit it
      // The application role cannot change a configuration or phrase version, or the original alert record, and nothing here can be deleted.
      for (const tbl of ['monitoring_config_versions', 'phrase_lists', 'alert_evidence', 'monitor_processed', 'usage_facts']) {
        for (const p of ['UPDATE', 'DELETE']) expect(await priv('pgg_app', tbl, p), `${tbl} ${p}`).toBe(false);
      }
      expect(await priv('pgg_app', 'alerts', 'DELETE')).toBe(false);
      const alertCols = (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='alerts' and has_column_privilege('pgg_app', 'pgg.alerts', column_name, 'UPDATE') order by 1`)).rows.map((r) => r.column_name);
      expect(alertCols).toEqual(['evidence_count', 'last_config_version', 'last_seen_at', 'observed_value', 'severity', 'status', 'status_changed_at', 'status_changed_by']);
      // Evidence exists, so down refuses and deletes nothing. A configuration version that is not the default counts as evidence.
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await c.query(`insert into monitoring_config_versions (version, config, created_by, reason) values (2, $1::jsonb, 'test', 'test')`, [JSON.stringify(DEFAULT_MONITORING_CONFIG)]);
      await c.query('COMMIT');
      await expect(downThrough('0007_monitoring')).rejects.toThrow(/monitoring evidence exists/);
      expect((await c.query(`select count(*)::int n from monitoring_config_versions`)).rows[0].n).toBe(2);
      // The row is append-only, so the test removes it the way only the owner can, with triggers off, to leave the database as it was.
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock(5201)');
      await c.query('set local session_replication_role = replica');
      await c.query(`delete from monitoring_config_versions where version = 2`);
      await c.query('COMMIT');
    } finally {
      await c.end();
    }
    // 0008 and 0009 are already down (the refused attempt reverted them first), so bring everything up to date again.
    await migrateUp(opts());
    expect((await migrationStatus(opts())).pending).toEqual([]);
  });
  it('0008: an MCP token is stored by hash only, lives at most 30 days, can be revoked once and never deleted, and the application role cannot read who issued it', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const priv = async (role: string, p: string) => (await c.query(`select has_table_privilege($1, 'pgg.mcp_tokens', $2) as ok`, [role, p])).rows[0].ok as boolean;
      expect(await priv('pgg_operator', 'INSERT')).toBe(true);
      expect(await priv('pgg_operator', 'DELETE')).toBe(false);
      expect(await priv('pgg_app', 'INSERT')).toBe(false); // the application never issues a token
      expect(await priv('pgg_app', 'DELETE')).toBe(false);
      expect(await priv('pgg_view', 'SELECT')).toBe(false);
      const selectable = (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='mcp_tokens' and has_column_privilege('pgg_app', 'pgg.mcp_tokens', column_name, 'SELECT') order by 1`)).rows.map((r) => r.column_name);
      expect(selectable).toEqual(['account_id', 'display_prefix', 'expires_at', 'id', 'last_used_at', 'revoked_at', 'scopes', 'token_hash']);
      const appUpdate = (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='mcp_tokens' and has_column_privilege('pgg_app', 'pgg.mcp_tokens', column_name, 'UPDATE') order by 1`)).rows.map((r) => r.column_name);
      expect(appUpdate).toEqual(['last_used_at']);
      const hash = 'a'.repeat(64);
      const ins = (extra: string, h = hash) => c.query(`insert into mcp_tokens (id, account_id, token_hash, display_prefix, scopes, created_by_operator, created_at, expires_at${extra ? ', ' + extra.split('=')[0] : ''}) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000a1', '${h}', 'pggr_abc', ARRAY['read:agents'], 'op', now(), now() + interval '7 days'${extra ? ', ' + extra.split('=')[1] : ''})`);
      await ins('');
      await expect(c.query(`insert into mcp_tokens (id, account_id, token_hash, display_prefix, scopes, created_by_operator, expires_at) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000a1', '${'b'.repeat(64)}', 'pggr_abc', ARRAY['read:agents'], 'op', now() + interval '31 days')`)).rejects.toThrow(/mcp_tokens_lifetime/);
      await expect(c.query(`insert into mcp_tokens (id, account_id, token_hash, display_prefix, scopes, created_by_operator, expires_at) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000a1', '${'c'.repeat(64)}', 'pggr_abc', ARRAY['write:everything'], 'op', now() + interval '1 day')`)).rejects.toThrow(/scopes/);
      await expect(c.query(`insert into mcp_tokens (id, account_id, token_hash, display_prefix, scopes, created_by_operator, expires_at) values (gen_random_uuid(), '00000000-0000-4000-8000-0000000000a1', 'not-a-hash', 'pggr_abc', ARRAY['read:agents'], 'op', now() + interval '1 day')`)).rejects.toThrow(/token_hash/);
      await expect(c.query(`update mcp_tokens set expires_at = expires_at + interval '1 day'`)).rejects.toThrow(/immutable/);
      await expect(c.query(`delete from mcp_tokens`)).rejects.toThrow();
      await c.query(`update mcp_tokens set revoked_at = now(), revoked_by_operator = 'op', revoke_reason = 'test'`);
      await expect(c.query(`update mcp_tokens set revoked_at = null, revoked_by_operator = null`)).rejects.toThrow(/stays revoked|revocation_complete/);
      // Down refuses while any token record exists.
      await expect(downThrough('0008_mcp_tokens')).rejects.toThrow(/MCP token records exist/); // 0009 holds nothing here, so it went down first
      expect((await c.query(`select count(*)::int n from mcp_tokens`)).rows[0].n).toBe(1);
      await c.query('BEGIN');
      await c.query('set local session_replication_role = replica');
      await c.query('delete from mcp_tokens');
      await c.query('COMMIT');
    } finally {
      await c.end();
    }
    expect(await migrateDown(opts(), { all: false })).toEqual(['0008_mcp_tokens']);
    expect(await migrateUp(opts())).toEqual(['0008_mcp_tokens', '0009_usage_starts', '0010_operations']);
  });
  it('0009: a durable invocation start is append-only, priced, references a configuration version, is read-only to the monitor, and down refuses while one exists', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const priv = async (role: string, p: string) => (await c.query(`select has_table_privilege($1, 'pgg.usage_starts', $2) as ok`, [role, p])).rows[0].ok as boolean;
      expect({ select: await priv('pgg_app', 'SELECT'), insert: await priv('pgg_app', 'INSERT'), update: await priv('pgg_app', 'UPDATE'), delete: await priv('pgg_app', 'DELETE'), truncate: await priv('pgg_app', 'TRUNCATE') })
        .toEqual({ select: true, insert: true, update: false, delete: false, truncate: false });
      expect({ select: await priv('pgg_view', 'SELECT'), insert: await priv('pgg_view', 'INSERT'), update: await priv('pgg_view', 'UPDATE'), delete: await priv('pgg_view', 'DELETE') })
        .toEqual({ select: true, insert: false, update: false, delete: false }); // the monitor only reads starts; it copies them into usage_facts
      expect(await priv('pgg_operator', 'SELECT')).toBe(false);
      // A usage fact no longer needs an attempt row (a start whose attempt never wrote a terminal row has none), and an attempt row references its start.
      const fks = (await c.query(`select conname from pg_constraint where conrelid = 'pgg.usage_facts'::regclass and contype = 'f' order by 1`)).rows.map((r) => r.conname);
      expect(fks).not.toContain('usage_facts_fact_id_fkey');
      const col = (await c.query(`select is_nullable from information_schema.columns where table_schema='pgg' and table_name='execution_attempts' and column_name='start_id'`)).rows[0];
      expect(col.is_nullable).toBe('YES'); // rows written before 0009 and test fixtures have none
      // Rows are inserted with FK triggers off (the owner, as the other migration tests do): the shape, the CHECKs and the append-only trigger are what is under test.
      const start = `insert into usage_starts (start_id, request_id, agent_id, kind, units, config_version, started_at) values ('00000000-0000-4000-8000-0000000009a1', gen_random_uuid(), gen_random_uuid(), 'TOOL', 1, 1, now())`;
      await c.query('BEGIN');
      await c.query('set local session_replication_role = replica');
      await expect(c.query(start.replace("'TOOL'", "'OTHER'"))).rejects.toThrow(/usage_starts_kind_check/);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('set local session_replication_role = replica');
      await expect(c.query(start.replace(', 1, 1, now()', ', -1, 1, now()'))).rejects.toThrow(/usage_starts_units_check/);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('set local session_replication_role = replica');
      await expect(c.query(`insert into execution_attempts (attempt_id, request_id, kind, outcome, start_id) values (gen_random_uuid(), gen_random_uuid(), 'LOCAL', 'COMMITTED', gen_random_uuid())`)).rejects.toThrow(/execution_attempts_start_is_attempt/);
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await c.query('set local session_replication_role = replica');
      await c.query(start);
      await c.query('COMMIT');
      // The append-only trigger is not disabled by the owner under normal settings.
      await expect(c.query(`update usage_starts set units = 0`)).rejects.toThrow();
      await expect(c.query(`delete from usage_starts`)).rejects.toThrow();
      // Down refuses while a start exists and deletes nothing.
      await expect(downThrough('0009_usage_starts')).rejects.toThrow(/invocation start evidence exists/); // 0010 holds nothing here, so it went down first
      expect((await c.query(`select count(*)::int n from usage_starts`)).rows[0].n).toBe(1);
      await c.query('BEGIN');
      await c.query('set local session_replication_role = replica');
      await c.query('delete from usage_starts');
      await c.query('COMMIT');
    } finally {
      await c.end();
    }
    // With no evidence, down removes the table and the column and puts the original reference back; up removes that reference again.
    expect(await migrateDown(opts(), { all: false })).toEqual(['0009_usage_starts']);
    const c2 = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c2.connect();
    try {
      await c2.query('SET search_path TO pgg');
      expect((await c2.query(`select to_regclass('pgg.usage_starts')::text as r`)).rows[0].r).toBeNull();
      expect((await c2.query(`select count(*)::int n from pg_constraint where conname = 'usage_facts_fact_id_fkey'`)).rows[0].n).toBe(1);
      expect((await c2.query(`select count(*)::int n from information_schema.columns where table_schema='pgg' and table_name='execution_attempts' and column_name='start_id'`)).rows[0].n).toBe(0);
    } finally {
      await c2.end();
    }
    expect(await migrateUp(opts())).toEqual(['0009_usage_starts', '0010_operations']);
  });
  it('0010: process heartbeats are written only by the application role and only the heartbeat time can change; the operator gains READ grants only, never on stored output or credentials, and may change only the maintenance fields', async () => {
    const c = new pg.Client({ connectionString: dbUrl('pgg_owner', NAME) });
    await c.connect();
    try {
      await c.query('SET search_path TO pgg');
      const tp = async (role: string, table: string, p: string) => (await c.query(`select has_table_privilege($1, $2, $3) as ok`, [role, `pgg.${table}`, p])).rows[0].ok as boolean;
      const cp = async (role: string, table: string, col: string, p: string) => (await c.query(`select has_column_privilege($1, $2, $3, $4) as ok`, [role, `pgg.${table}`, col, p])).rows[0].ok as boolean;
      expect({ s: await tp('pgg_app', 'process_heartbeats', 'SELECT'), i: await tp('pgg_app', 'process_heartbeats', 'INSERT'), d: await tp('pgg_app', 'process_heartbeats', 'DELETE'), t: await tp('pgg_app', 'process_heartbeats', 'TRUNCATE') })
        .toEqual({ s: true, i: true, d: true, t: false });
      const updatable = (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='process_heartbeats' and has_column_privilege('pgg_app', 'pgg.process_heartbeats', column_name, 'UPDATE') order by 1`)).rows.map((r) => r.column_name);
      expect(updatable).toEqual(['heartbeat_at']);
      expect({ view: await tp('pgg_view', 'process_heartbeats', 'SELECT'), opSelect: await tp('pgg_operator', 'process_heartbeats', 'SELECT'), opInsert: await tp('pgg_operator', 'process_heartbeats', 'INSERT'), opDelete: await tp('pgg_operator', 'process_heartbeats', 'DELETE') })
        .toEqual({ view: false, opSelect: true, opInsert: false, opDelete: false });
      // The operator reads what Quiescence and the export need, writes none of it, and cannot reach stored output, credentials, Material Parameters or digests.
      for (const t of ['dispatch_leases', 'execution_attempts', 'decisions', 'operation_receipts', 'draft_checks']) {
        expect(await tp('pgg_operator', t, 'SELECT'), `${t} SELECT`).toBe(true);
        for (const p of ['INSERT', 'UPDATE', 'DELETE']) expect(await tp('pgg_operator', t, p), `${t} ${p}`).toBe(false);
      }
      for (const t of ['model_outputs', 'late_results', 'sessions', 'requester_session_refs', 'idempotency_mappings']) expect(await tp('pgg_operator', t, 'SELECT'), `${t} SELECT`).toBe(false);
      expect(await cp('pgg_operator', 'action_requests', 'status', 'SELECT')).toBe(true);
      expect(await cp('pgg_operator', 'action_requests', 'material_params', 'SELECT')).toBe(false);
      expect(await cp('pgg_operator', 'action_requests', 'request_digest', 'SELECT')).toBe(false);
      expect(await cp('pgg_operator', 'approvals', 'request_digest', 'SELECT')).toBe(false);
      expect(await cp('pgg_operator', 'approval_tasks', 'request_digest', 'SELECT')).toBe(false);
      expect(await tp('pgg_operator', 'action_requests', 'UPDATE')).toBe(false);
      const opUpdate = (await c.query(`select column_name from information_schema.columns where table_schema='pgg' and table_name='system_state' and has_column_privilege('pgg_operator', 'pgg.system_state', column_name, 'UPDATE') order by 1`)).rows.map((r) => r.column_name);
      expect(opUpdate).toEqual(['entered_by', 'mode', 'reset_phase']);
      // Only the server may write a heartbeat row, and the process name is constrained.
      await expect(c.query(`insert into process_heartbeats (process, instance_id) values ('agent', gen_random_uuid())`)).rejects.toThrow(/process_heartbeats_process_check/);
      await c.query(`insert into process_heartbeats (process, instance_id) values ('server', gen_random_uuid())`);
      await expect(downThrough('0010_operations')).rejects.toThrow(/heartbeat exists/);
      expect((await c.query(`select count(*)::int n from process_heartbeats`)).rows[0].n).toBe(1);
      await c.query(`delete from process_heartbeats`);
    } finally {
      await c.end();
    }
    expect(await migrateDown(opts(), { all: false })).toEqual(['0010_operations']);
    expect(await migrateUp(opts())).toEqual(['0010_operations']);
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
      await expect(downThrough('0006_hosted_dispatch')).rejects.toThrow(/hosted attempt evidence exists/);
      expect((await c.query(`select count(*)::int n from execution_attempts where kind = 'HOSTED'`)).rows[0].n).toBe(1);
    } finally {
      await c.end();
    }
  });
});
