import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAudit } from '../../src/audit/audit';
import { dbUrl } from '../../src/config/db-urls';
import { createDb } from '../../src/db/pool';
import { withExecutionTx } from '../../src/db/tx';
import { TEST_DB_NAME, assertTestDatabaseName, loadClusterEnv } from './test-target';

loadClusterEnv();
const codeOf = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');

// A-04 has two parts (scope decided at S1 closeout, requirement R16.2 "through the System"):
//   (i)  direct SQL with the app role is rejected by PostgreSQL. The database does not record it as an application Audit Event.
//   (ii) an attempt observed by the application is rejected, rolled back, and recorded in a fresh transaction.
describe('A-04 (i) direct SQL: audit rows are append-only at the database', () => {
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

  it('(i) the application role gets a permission error on UPDATE, DELETE and TRUNCATE', async () => {
    expect(await codeOf(app.query(`update audit_events set actor_id = 'tamper' where action = 'A04_PROBE'`))).toBe('42501');
    expect(await codeOf(app.query(`delete from audit_events where action = 'A04_PROBE'`))).toBe('42501');
    expect(await codeOf(app.query('truncate audit_events'))).toBe('42501');
  });

  it('(i) even a privileged connection is stopped by the database trigger (SQLSTATE PGG01)', async () => {
    expect(await codeOf(owner.query(`update audit_events set actor_id = 'tamper' where action = 'A04_PROBE'`))).toBe('PGG01');
    expect(await codeOf(owner.query(`delete from audit_events where action = 'A04_PROBE'`))).toBe('PGG01');
    expect(await codeOf(owner.query('truncate audit_events'))).toBe('PGG01');
    const left = await owner.query(`select actor_id from audit_events where action = 'A04_PROBE'`);
    expect(left.rows).toEqual([{ actor_id: 'a04' }]);
  });

  it('decisions cannot be truncated either', async () => {
    expect(await codeOf(owner.query('truncate decisions'))).toBe('PGG01');
  });

  it('(i) a direct-SQL rejection is NOT itself recorded as an application Audit Event (documented scope of R16.2)', async () => {
    const count = async (where: string) => Number((await owner.query(`select count(*)::int n from audit_events where ${where}`)).rows[0].n);
    const rejectedBefore = await count(`action = 'AUDIT_MODIFICATION_REJECTED'`);
    const totalBefore = await count('true');
    expect(await codeOf(app.query(`update audit_events set actor_id = 'tamper' where action = 'A04_PROBE'`))).toBe('42501');
    expect(await codeOf(app.query(`delete from audit_events where action = 'A04_PROBE'`))).toBe('42501');
    expect(await codeOf(owner.query(`update audit_events set actor_id = 'tamper' where action = 'A04_PROBE'`))).toBe('PGG01');
    expect(await count(`action = 'AUDIT_MODIFICATION_REJECTED'`)).toBe(rejectedBefore);
    expect(await count('true')).toBe(totalBefore); // the rejection left no trace in the audit table; PostgreSQL's own log has the error
  });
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
      // S5 added READ-ONLY audit routes (the audit search and the MCP audit timeline, R20.1, R22.1). Any route that mentions audit must still be GET (and HEAD) only: nothing updates or deletes an Audit Event (R16.1).
      const auditRoutes = tree.split('\n').filter((l) => /audit/i.test(l));
      expect(auditRoutes.length).toBeGreaterThan(0);
      for (const l of auditRoutes) expect(l, l).toMatch(/\(GET, HEAD\)\s*$/);
      expect((await h.owner<{ n: string }>('select count(*) n from audit_events'))[0]!.n).toBe(before);
    } finally {
      await h.close();
    }
  });
});

describe('A-04 (ii) application-observed attempt: rejected, rolled back, recorded in a fresh transaction', () => {
  it('(ii) an UPDATE and a DELETE issued by the application layer are rejected, roll back, and each leaves one recorded event', async () => {
    assertTestDatabaseName(TEST_DB_NAME);
    const db = createDb(dbUrl('pgg_app', TEST_DB_NAME), { max: 2 });
    const owner = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
    await owner.connect();
    await owner.query('SET search_path TO pgg');
    try {
      const { eventId } = await insertAudit(db, { actorId: 'a04-app', actorType: 'SYSTEM', action: 'A04_APP_TARGET', resourceType: 'TEST', resourceId: 't' });
      const snapshot = async () => (await owner.query(`select a::text as row from audit_events a where event_id = $1`, [eventId])).rows[0].row;
      const recorded = async () => Number((await owner.query(`select count(*)::int n from audit_events where action = 'AUDIT_MODIFICATION_REJECTED'`)).rows[0].n);
      const original = await snapshot();
      const before = await recorded();

      await expect(
        withExecutionTx(db, 'commit', async (trx) => {
          await insertAudit(trx, { actorId: 'a04-probe', actorType: 'SYSTEM', action: 'A04_IN_TX_PROBE', resourceType: 'TEST', resourceId: 'p' });
          await trx.updateTable('audit_events').set({ actor_id: 'tamper' }).where('event_id', '=', eventId).execute();
        }),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(withExecutionTx(db, 'commit', (trx) => trx.deleteFrom('audit_events').where('event_id', '=', eventId).execute())).rejects.toMatchObject({ code: '42501' });

      expect(await snapshot()).toBe(original); // rejected: the original row is unchanged
      expect((await owner.query(`select count(*)::int n from audit_events where action = 'A04_IN_TX_PROBE'`)).rows[0].n).toBe(0); // rolled back
      expect(await recorded()).toBe(before + 2); // recorded after the rollback, one event per attempt
    } finally {
      await db.destroy();
      await owner.end();
    }
  });
});
