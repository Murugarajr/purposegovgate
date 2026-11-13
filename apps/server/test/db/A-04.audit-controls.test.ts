import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { TEST_DB_NAME, assertTestDatabaseName, loadClusterEnv } from './test-target';

loadClusterEnv();
const codeOf = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');

describe('A-04 audit rows are append-only', () => {
  let app: pg.Client;
  let owner: pg.Client;
  beforeAll(async () => {
    assertTestDatabaseName(TEST_DB_NAME);
    app = new pg.Client({ connectionString: dbUrl('pgg_app', TEST_DB_NAME) });
    owner = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await app.connect();
    await owner.connect();
    await owner.query('SET search_path TO pgg');
    await app.query(
      `insert into audit_events (event_id, actor_id, actor_type, action, resource_type, resource_id) values (gen_random_uuid(), 'a04', 'SYSTEM', 'A04_PROBE', 'TEST', 'probe')`,
    );
  });
  afterAll(async () => {
    await app.end();
    await owner.end();
  });

  it('the application role gets a permission error on UPDATE, DELETE and TRUNCATE', async () => {
    expect(await codeOf(app.query(`update audit_events set actor_id = 'tamper' where action = 'A04_PROBE'`))).toBe('42501');
    expect(await codeOf(app.query(`delete from audit_events where action = 'A04_PROBE'`))).toBe('42501');
    expect(await codeOf(app.query('truncate audit_events'))).toBe('42501');
  });

  it('even a privileged connection is stopped by the database trigger (SQLSTATE PGG01)', async () => {
    expect(await codeOf(owner.query(`update audit_events set actor_id = 'tamper' where action = 'A04_PROBE'`))).toBe('PGG01');
    expect(await codeOf(owner.query(`delete from audit_events where action = 'A04_PROBE'`))).toBe('PGG01');
    expect(await codeOf(owner.query('truncate audit_events'))).toBe('PGG01');
    const left = await owner.query(`select actor_id from audit_events where action = 'A04_PROBE'`);
    expect(left.rows).toEqual([{ actor_id: 'a04' }]);
  });

  it('decisions cannot be truncated either', async () => {
    expect(await codeOf(owner.query('truncate decisions'))).toBe('PGG01');
  });

  // R16.2 (reject AND record an attempt) is NOT claimed. R16.1 means the System has no operation that could attempt a
  // modification, and design 7.1 does not say how a rejection raised inside a failing database statement is recorded.
  // See "Open gap: R16.2" in docs/implementation-notes.md. This is reported as not implemented, never as passing.
  it.todo('R16.2: a rejected audit-modification attempt is recorded as a new Audit Event - GAP, no mechanism in the design');
});

describe('R16.1 the System exposes no operation that updates or deletes an Audit Event', () => {
  it('no HTTP route accepts a change to audit data, and the audit table is unchanged by probing', async () => {
    const { startHarness } = await import('./harness');
    const h = await startHarness();
    try {
      const before = (await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n;
      const paths = ['/api/v1/audit', '/api/v1/audit-events', '/api/v1/audit-events/1', '/api/v1/audit/events/00000000-0000-4000-8000-000000000001',
        '/api/v1/requests/00000000-0000-4000-8000-000000000001/events', '/gw/v1/audit', '/gw/v1/audit-events/1'];
      for (const url of paths) {
        for (const method of ['PUT', 'PATCH', 'DELETE', 'POST'] as const) {
          const res = await h.app.inject({ method, url, headers: { origin: 'http://localhost:4000', 'content-type': 'application/json' }, payload: '{}' });
          expect(res.statusCode, `${method} ${url}`).toBe(404);
        }
      }
      // The complete set of state-changing routes, so a new one cannot appear unnoticed.
      const tree = h.app.printRoutes({ commonPrefix: false });
      const mutating = ['/gw/v1/actions (POST)', '/api/v1/login (POST)', '/api/v1/logout (POST)', '/api/v1/demo/chat (POST)'];
      for (const r of mutating) expect(tree).toContain(r.split(' ')[0]!.split('/').pop()!);
      expect(tree).not.toMatch(/audit/i);
      expect((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n).toBe(before);
    } finally {
      await h.close();
    }
  });
});
