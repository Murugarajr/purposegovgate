import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAudit } from '../../src/audit/audit';
import { classifyAuditModification, STATEMENT_VERB, verbOfSql, type RejectionLogger } from '../../src/audit/rejection';
import { dbUrl } from '../../src/config/db-urls';
import { createDb, type Db } from '../../src/db/pool';
import { withExecutionTx, withGovernanceTx } from '../../src/db/tx';
import { PROTECTED_MARKERS, startHarness, type Harness } from './harness';
import { TEST_DB_NAME, assertTestDatabaseName } from './test-target';

// R16.2: "IF any user, including an Administrator, attempts to modify or delete an Audit Event through the System, THEN THE
// System SHALL reject the attempt and record it as a new Audit Event."
// These tests cover attempts observed by the application's database layer. They add no endpoint. Direct SQL outside the
// application is out of scope here and is not claimed (see docs/implementation-notes.md).
const TAMPER_VALUE = 'SECRET-TAMPER-VALUE-4711';
const ROW_SENTINEL = 'R162-SENTINEL-ROW-CONTENT';

let h: Harness;
let db: Db;
const logs: { fields: Record<string, unknown>; msg: string }[] = [];
const logger: RejectionLogger = { error: (fields, msg) => void logs.push({ fields, msg }) };

beforeAll(async () => {
  h = await startHarness();
  assertTestDatabaseName(TEST_DB_NAME);
  db = createDb(dbUrl('pgg_app', TEST_DB_NAME), { max: 4, logger });
});
afterAll(async () => {
  await db.destroy();
  await h.close();
});

const rejections = () =>
  h.owner<{ seq: string; actor_id: string; actor_type: string; payload_summary: Record<string, unknown>; row: string }>(
    `select seq::text, actor_id, actor_type, payload_summary, a::text as row from audit_events a where action = 'AUDIT_MODIFICATION_REJECTED' order by a.seq`,
  );

async function seedTarget(): Promise<{ eventId: string; seq: string; row: string }> {
  const { eventId } = await insertAudit(db, {
    actorId: 'r162-target', actorType: 'SYSTEM', action: 'R162_TARGET', resourceType: 'TEST', resourceId: 't', payload: { note: ROW_SENTINEL },
  });
  const r = await h.owner<{ seq: string; row: string }>(`select seq::text, a::text as row from audit_events a where event_id = $1`, [eventId]);
  return { eventId, seq: r[0]!.seq, row: r[0]!.row };
}
const rowOf = async (eventId: string) => (await h.owner<{ row: string }>(`select a::text as row from audit_events a where event_id = $1`, [eventId]))[0]?.row;

describe('R16.2 application-observed attempts are rejected, rolled back, and recorded', () => {
  const attempts = {
    UPDATE: (trx: Parameters<Parameters<typeof withExecutionTx>[2]>[0], id: string) =>
      trx.updateTable('audit_events').set({ actor_id: TAMPER_VALUE }).where('event_id', '=', id).execute(),
    DELETE: (trx: Parameters<Parameters<typeof withExecutionTx>[2]>[0], id: string) => trx.deleteFrom('audit_events').where('event_id', '=', id).execute(),
    TRUNCATE: (trx: Parameters<Parameters<typeof withExecutionTx>[2]>[0]) => sql`truncate audit_events`.execute(trx),
  };

  it.each(['UPDATE', 'DELETE', 'TRUNCATE'] as const)('%s: rejected, original unchanged, whole transaction rolled back, rejection event survives', async (verb) => {
    const target = await seedTarget();
    const before = (await rejections()).length;
    const probe = `R162_IN_TX_PROBE_${verb}`;

    await expect(
      withExecutionTx(db, 'commit', async (trx) => {
        await insertAudit(trx, { actorId: 'r162-probe', actorType: 'SYSTEM', action: probe, resourceType: 'TEST', resourceId: 'p' }); // must roll back
        await attempts[verb](trx, target.eventId);
      }),
    ).rejects.toMatchObject({ code: '42501' }); // the original error reaches the caller unchanged

    expect(await rowOf(target.eventId)).toBe(target.row); // the original audit row is unchanged
    const probes = await h.owner<{ n: string }>(`select count(*) n from audit_events where action = $1`, [probe]);
    expect(probes[0]!.n).toBe('0'); // the failed transaction rolled back completely

    const after = await rejections();
    expect(after).toHaveLength(before + 1); // exactly one new event, written after the rollback
    const ev = after.at(-1)!;
    expect(Number(ev.seq)).toBeGreaterThan(Number(target.seq)); // appended through the normal identity sequence
    expect(ev).toMatchObject({ actor_id: 'application', actor_type: 'SYSTEM' });
    expect(ev.payload_summary).toMatchObject({ attempted_operation: verb, sqlstate: '42501', transaction_kind: 'commit' });
  });

  it('records attempts made inside a governance transaction too', async () => {
    const target = await seedTarget();
    const before = (await rejections()).length;
    await expect(withGovernanceTx(db, (trx) => attempts.DELETE(trx, target.eventId))).rejects.toMatchObject({ code: '42501' });
    const after = await rejections();
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)!.payload_summary).toMatchObject({ attempted_operation: 'DELETE', transaction_kind: 'govern' });
    expect(await rowOf(target.eventId)).toBe(target.row);
  });

  it('the event holds no protected contents, secrets, SQL text, attempted values or original row content', async () => {
    const target = await seedTarget();
    await expect(withExecutionTx(db, 'commit', (trx) => attempts.UPDATE(trx, target.eventId))).rejects.toBeTruthy();
    const ev = (await rejections()).at(-1)!;
    const text = ev.row;
    for (const forbidden of [TAMPER_VALUE, ROW_SENTINEL, target.eventId, 'update "audit_events"', ...PROTECTED_MARKERS,
      h.secrets.integrationKey, h.secrets.agentInboundKey, h.secrets.digestKey, h.secrets.sessionSecret, ...Object.values(h.secrets.passwords)]) {
      expect(text.includes(forbidden), `rejection event contains ${forbidden.slice(0, 12)}…`).toBe(false);
    }
    expect(Object.keys(ev.payload_summary).sort()).toEqual(['attempted_operation', 'outcome', 'rejected_by', 'sqlstate', 'transaction_kind']);
  });

  it('no privilege was widened: the application role still cannot update, delete or truncate audit events', async () => {
    const r = await h.owner<{ u: boolean; d: boolean; t: boolean; i: boolean }>(
      `select has_table_privilege('pgg_app','pgg.audit_events','UPDATE') u, has_table_privilege('pgg_app','pgg.audit_events','DELETE') d,
              has_table_privilege('pgg_app','pgg.audit_events','TRUNCATE') t, has_table_privilege('pgg_app','pgg.audit_events','INSERT') i`,
    );
    expect(r[0]).toEqual({ u: false, d: false, t: false, i: true });
    const who = await sql<{ u: string }>`select current_user as u`.execute(db);
    expect(who.rows[0]!.u).toBe('pgg_app'); // the rejection event is written by the same application role, not an operator credential
  });
});

describe('R16.2 a failed rejection write never permits the change and never recurses', () => {
  it('when the rejection event cannot be written: still rejected, nothing recorded, one sanitized operational log, no loop', async () => {
    const target = await seedTarget();
    const before = (await rejections()).length;
    logs.length = 0;
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let error: unknown;
    try {
      await withExecutionTx(db, 'commit', (trx) => trx.updateTable('audit_events').set({ actor_id: TAMPER_VALUE }).where('event_id', '=', target.eventId).execute());
    } catch (e) {
      error = e;
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(error).toMatchObject({ code: '42501' }); // the modification is still rejected, with the original error
    expect(await rowOf(target.eventId)).toBe(target.row);
    expect(await rejections()).toHaveLength(before); // and nothing is claimed as recorded
    expect(logs).toHaveLength(1); // exactly one: the failure path does not log recursively or retry
    expect(logs[0]!.fields).toMatchObject({ event: 'audit_rejection_not_recorded', attempted_operation: 'UPDATE', sqlstate: '42501' });
    expect(logs[0]!.msg).toMatch(/could NOT be recorded/);
    const logged = JSON.stringify(logs);
    for (const forbidden of [TAMPER_VALUE, ROW_SENTINEL, target.eventId, 'audit_events"', h.secrets.integrationKey, ...Object.values(h.secrets.passwords)]) {
      expect(logged.includes(forbidden)).toBe(false);
    }
  });

  it('a logger that itself throws changes nothing: the modification is still rejected with the original error', async () => {
    const throwing = createDb(dbUrl('pgg_app', TEST_DB_NAME), { max: 2, logger: { error: () => { throw new Error('logger down'); } } });
    const target = await seedTarget();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let error: unknown;
    try {
      await withExecutionTx(throwing, 'commit', (trx) => trx.deleteFrom('audit_events').where('event_id', '=', target.eventId).execute());
    } catch (e) {
      error = e;
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
      await throwing.destroy();
    }
    expect(error).toMatchObject({ code: '42501' });
    expect((error as Error).message).not.toMatch(/logger down/);
    expect(await rowOf(target.eventId)).toBe(target.row);
  });

  it('with no logger registered the failure evidence still goes somewhere safe (stderr) and the change is still rejected', async () => {
    const bare = createDb(dbUrl('pgg_app', TEST_DB_NAME), { max: 2 });
    const target = await seedTarget();
    const written: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    (process.stderr as unknown as { write: (s: string) => boolean }).write = (s: string) => (written.push(String(s)), true);
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    try {
      await expect(withExecutionTx(bare, 'commit', (trx) => trx.updateTable('audit_events').set({ actor_id: TAMPER_VALUE }).where('event_id', '=', target.eventId).execute())).rejects.toMatchObject({ code: '42501' });
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
      (process.stderr as unknown as { write: unknown }).write = orig;
      await bare.destroy();
    }
    const out = written.join('');
    expect(out).toContain('audit_rejection_not_recorded');
    expect(out).not.toContain(TAMPER_VALUE);
    expect(await rowOf(target.eventId)).toBe(target.row);
  });
});

describe('R16.2 classification is strict', () => {
  const err = (code: string, message: string, verb?: string) => Object.assign(new Error(message), { code, ...(verb ? { [STATEMENT_VERB]: verb } : {}) });

  it('recognises the trigger error (PGG01) and a permission error for a modifying statement', () => {
    expect(classifyAuditModification(err('PGG01', 'audit_events is append-only: UPDATE is not permitted'))).toEqual({ operation: 'UPDATE', sqlstate: 'PGG01' });
    expect(classifyAuditModification(err('PGG01', 'audit_events is append-only: TRUNCATE is not permitted'))).toEqual({ operation: 'TRUNCATE', sqlstate: 'PGG01' });
    expect(classifyAuditModification(err('42501', 'permission denied for table audit_events', 'DELETE'))).toEqual({ operation: 'DELETE', sqlstate: '42501' });
  });

  it('does not treat a failed audit WRITE or READ as a modification attempt', () => {
    expect(classifyAuditModification(err('42501', 'permission denied for table audit_events', 'INSERT'))).toBeNull(); // R16.5 case
    expect(classifyAuditModification(err('42501', 'permission denied for table audit_events', 'SELECT'))).toBeNull();
    expect(classifyAuditModification(err('42501', 'permission denied for table audit_events'))).toBeNull(); // statement unknown
  });

  it('ignores other tables, other errors and non-errors', () => {
    expect(classifyAuditModification(err('42501', 'permission denied for table decisions', 'UPDATE'))).toBeNull();
    expect(classifyAuditModification(err('PGG01', 'decisions is append-only: UPDATE is not permitted'))).toBeNull();
    expect(classifyAuditModification(err('23505', 'duplicate key value violates unique constraint "audit_events_pkey"', 'INSERT'))).toBeNull();
    expect(classifyAuditModification(null)).toBeNull();
    expect(classifyAuditModification('boom')).toBeNull();
  });

  it('derives the statement type from SQL text only', () => {
    expect(verbOfSql('update "audit_events" set "actor_id" = $1')).toBe('UPDATE');
    expect(verbOfSql('  DELETE from audit_events')).toBe('DELETE');
    expect(verbOfSql('truncate audit_events')).toBe('TRUNCATE');
    expect(verbOfSql('insert into audit_events default values')).toBe('INSERT');
    expect(verbOfSql('with x as (delete from audit_events returning 1) select 1')).toBe('DELETE');
    expect(verbOfSql('select 1')).toBe('SELECT');
  });

  it('an audit-write failure during intake (A-01) is reported as AUDIT_WRITE_FAILED and is NOT recorded as tampering', async () => {
    const before = (await rejections()).length;
    const ref = await h.ref();
    await h.owner('REVOKE INSERT ON audit_events FROM pgg_app');
    let r;
    try {
      r = await h.post(h.body(), { ref });
    } finally {
      await h.owner('GRANT INSERT ON audit_events TO pgg_app');
    }
    expect(r.json.error).toBe('AUDIT_WRITE_FAILED');
    expect(await rejections()).toHaveLength(before);
  });
});

describe('R16.2 the trigger path (PGG01), reached through a pool that holds more privilege than the application role', () => {
  it('records the rejection too. The connection here is the failing pool itself; the handler adds no credential of its own', async () => {
    // Only this test's own simulated "over-privileged application pool" uses the owner role, to reach the trigger error.
    assertTestDatabaseName(TEST_DB_NAME);
    const priv = createDb(dbUrl('pgg_owner', TEST_DB_NAME), { max: 2, logger });
    try {
      await priv.executeQuery(sql`set search_path to pgg`.compile(priv));
    } catch {
      /* the search_path is set per statement below */
    }
    const target = await seedTarget();
    const before = (await rejections()).length;
    await expect(
      withExecutionTx(priv, 'commit', (trx) => sql`update pgg.audit_events set actor_id = ${TAMPER_VALUE} where event_id = ${target.eventId}`.execute(trx)),
    ).rejects.toMatchObject({ code: 'PGG01' });
    await priv.destroy();
    const after = await rejections();
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)!.payload_summary).toMatchObject({ attempted_operation: 'UPDATE', sqlstate: 'PGG01', rejected_by: 'append-only trigger' });
    expect(after.at(-1)!.row).not.toContain(TAMPER_VALUE);
    expect(await rowOf(target.eventId)).toBe(target.row);
  });
});
