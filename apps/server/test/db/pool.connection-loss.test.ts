import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { classifyDbError } from '../../src/db/errors';
import { createDb, type Db } from '../../src/db/pool';
import { withExecutionTx } from '../../src/db/tx';
import { TEST_DB_NAME, assertTestDatabaseName, loadClusterEnv } from './test-target';

// The same case as test/unit/pool.client-loss.test.ts, against a real PostgreSQL: the server ends a connection that is checked out inside a
// governed transaction. Before the fix this ended the process with an unhandled `error` event on the pg client.
loadClusterEnv();
let app: Db;
let owner: pg.Client;
beforeAll(async () => {
  assertTestDatabaseName(TEST_DB_NAME);
  app = createDb(dbUrl('pgg_app', TEST_DB_NAME), { max: 2 });
  owner = new pg.Client({ connectionString: dbUrl('pgg_owner', TEST_DB_NAME) });
  owner.on('error', () => undefined);
  await owner.connect();
});
afterAll(async () => {
  await app.destroy();
  await owner.end();
});

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
/** Records anything that would have crashed the process. */
function watchProcess() {
  const seen: unknown[] = [];
  const on = (e: unknown) => void seen.push(e);
  process.on('uncaughtException', on);
  process.on('unhandledRejection', on);
  cleanups.push(() => {
    process.off('uncaughtException', on);
    process.off('unhandledRejection', on);
  });
  return seen;
}
const backendPid = async (trx: Parameters<Parameters<typeof withExecutionTx>[2]>[0]) =>
  Number((await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx)).rows[0]!.pid);

describe('a governed transaction whose connection the server ends', () => {
  it.each([
    ['an administrator terminates the backend (pg_terminate_backend)', 'terminate' as const],
    ['idle_in_transaction_session_timeout ends the session', 'idle' as const],
  ])('rejects as CONNECTION_LOST, keeps the process alive and moves on to a new connection when %s', async (_label, how) => {
    const seen = watchProcess();
    let lostPid = 0;
    let reached = false;
    const failure = await withExecutionTx(app, 'intake', async (trx) => {
      lostPid = await backendPid(trx);
      if (how === 'terminate') {
        await owner.query('select pg_terminate_backend($1, 5000)', [lostPid]); // returns once the backend is gone
      } else {
        await sql`select set_config('idle_in_transaction_session_timeout', '1s', true)`.execute(trx); // the role default is 10 s; this keeps the test short
        await settle(2500); // nothing is sent for longer than the timeout
      }
      await sql`select 1`.execute(trx);
      reached = true;
    }).then(() => undefined, (e: unknown) => e);

    expect(reached).toBe(false);
    expect(failure).toBeInstanceOf(Error);
    expect(classifyDbError(failure).kind).toBe('CONNECTION_LOST');

    await settle(300); // the client's own `error` event can arrive after the query has rejected
    expect(seen).toEqual([]);

    const next = await withExecutionTx(app, 'intake', backendPid);
    expect(next).not.toBe(lostPid);
    const gone = await owner.query('select count(*)::int as n from pg_stat_activity where pid = $1', [lostPid]);
    expect(gone.rows[0].n).toBe(0);
  });
});
