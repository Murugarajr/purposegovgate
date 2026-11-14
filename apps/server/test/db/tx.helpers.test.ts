import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUrl } from '../../src/config/db-urls';
import { classifyDbError } from '../../src/db/errors';
import { createDb, type Db } from '../../src/db/pool';
import {
  GOV_LOCK_KEY, NestedGovernedTransactionError, assertNoGovernedTransaction, assertReadCommitted, withExecutionTx, withGovernanceTx,
} from '../../src/db/tx';
import { TEST_DB_NAME, assertTestDatabaseName, loadClusterEnv } from './test-target';

loadClusterEnv();
let app: Db;
let operator: Db;
beforeAll(() => {
  assertTestDatabaseName(TEST_DB_NAME);
  app = createDb(dbUrl('pgg_app', TEST_DB_NAME), { max: 8 });
  operator = createDb(dbUrl('pgg_operator', TEST_DB_NAME), { max: 2 });
});
afterAll(async () => {
  await app.destroy();
  await operator.destroy();
});

const l1Mode = async (trx: Parameters<Parameters<typeof withExecutionTx>[2]>[0]) => {
  const r = await sql<{ mode: string }>`
    select mode from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and objid = ${GOV_LOCK_KEY} and objsubid = 1`.execute(trx);
  return r.rows.map((x) => x.mode);
};
const setting = async (trx: Parameters<Parameters<typeof withExecutionTx>[2]>[0], name: string) =>
  (await sql<{ v: string }>`select current_setting(${name}) as v`.execute(trx)).rows[0]!.v;

describe('tx.helpers', () => {
  it('execution transactions hold L1 in SHARED mode, governance transactions in EXCLUSIVE mode', async () => {
    expect(await withExecutionTx(app, 'intake', l1Mode)).toEqual(['ShareLock']);
    expect(await withGovernanceTx(operator, l1Mode)).toEqual(['ExclusiveLock']);
  });

  it('applies the bounded timeouts of each profile and READ COMMITTED', async () => {
    await withExecutionTx(app, 'intake', async (trx) => {
      expect(await setting(trx, 'lock_timeout')).toBe('2s');
      expect(await setting(trx, 'statement_timeout')).toBe('5s');
      expect(await setting(trx, 'transaction_isolation')).toBe('read committed');
    });
    await withGovernanceTx(operator, async (trx) => {
      expect(await setting(trx, 'lock_timeout')).toBe('5s');
      expect(await setting(trx, 'statement_timeout')).toBe('15s');
    });
    await withGovernanceTx(operator, async (trx) => {
      expect(await setting(trx, 'lock_timeout')).toBe('30s');
    }, { profile: 'maintenance' });
    await expect(assertReadCommitted(app)).resolves.toBeUndefined();
  });

  it('nested governed transactions throw, in every combination', async () => {
    await expect(withExecutionTx(app, 'intake', () => withExecutionTx(app, 'commit', async () => 1))).rejects.toBeInstanceOf(NestedGovernedTransactionError);
    await expect(withExecutionTx(app, 'intake', () => withGovernanceTx(operator, async () => 1))).rejects.toBeInstanceOf(NestedGovernedTransactionError);
    await expect(withGovernanceTx(operator, () => withExecutionTx(app, 'intake', async () => 1))).rejects.toBeInstanceOf(NestedGovernedTransactionError);
  });

  it('a network call guard fails inside a governed transaction and passes outside', async () => {
    expect(() => assertNoGovernedTransaction()).not.toThrow();
    await withExecutionTx(app, 'intake', async () => {
      expect(() => assertNoGovernedTransaction()).toThrow(/governed transaction/);
    });
  });

  it('a governance change waits for in-flight execution transactions and the reverse (shared vs exclusive)', async () => {
    const order: string[] = [];
    const exec = withExecutionTx(app, 'intake', async () => {
      order.push('exec-start');
      await new Promise((r) => setTimeout(r, 400));
      order.push('exec-end');
    });
    await new Promise((r) => setTimeout(r, 100));
    const gov = withGovernanceTx(operator, async () => {
      order.push('gov');
    });
    await Promise.all([exec, gov]);
    expect(order).toEqual(['exec-start', 'exec-end', 'gov']);
  });

  it('two execution transactions run concurrently (shared mode)', async () => {
    // Deterministic, no wall-clock margin: A stays open until B has run INSIDE its own transaction. If shared L1 made B wait for A,
    // B could never run while A is open, A would never be released, and the bounded wait below would fail the test.
    const order: string[] = [];
    let release!: () => void;
    const bRan = new Promise<void>((r) => { release = r; });
    let aStarted!: () => void;
    const aIsOpen = new Promise<void>((r) => { aStarted = r; });
    const a = withExecutionTx(app, 'intake', async () => {
      order.push('a-start');
      aStarted();
      await Promise.race([bRan, new Promise((_, rej) => setTimeout(() => rej(new Error('B did not run while A was open')), 10_000))]);
      order.push('a-end');
    });
    await aIsOpen; // B starts only once A is open and holding L1: no head-start timer
    const b = withExecutionTx(app, 'intake', async () => {
      order.push('b');
      release();
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a-start', 'b', 'a-end']);
  });

  it('the database rejects a governance-table write that lacks the exclusive lock (PGG02)', async () => {
    const owner = (await operator.selectFrom('accounts').select('id').limit(1).executeTakeFirstOrThrow()).id;
    const attempt = operator.insertInto('vendors').values({
      id: '00000000-0000-4000-8000-00000000ffff', name: 'unguarded', description: 'x', owner_account_id: owner, status: 'ACTIVE',
    }).execute();
    await expect(attempt).rejects.toMatchObject({ code: 'PGG02' });
    // Under a shared lock it is rejected too: only exclusive mode may write.
    await expect(
      withExecutionTx(operator, 'intake', (trx) =>
        trx.insertInto('vendors').values({
          id: '00000000-0000-4000-8000-00000000fffe', name: 'shared', description: 'x', owner_account_id: owner, status: 'ACTIVE',
        }).execute(),
      ),
    ).rejects.toMatchObject({ code: 'PGG02' });
  });

  it('a transaction that throws rolls back', async () => {
    await expect(
      withGovernanceTx(operator, async (trx) => {
        await sql`insert into policy_versions (version, created_by) values ('rollback-probe', 'test')`.execute(trx);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    const r = await sql<{ n: string }>`select count(*) n from policy_versions where version = 'rollback-probe'`.execute(operator);
    expect(r.rows[0]!.n).toBe('0');
  });
});

describe('SQLSTATE mapping (design 3.2.6)', () => {
  const cases: [string, string, boolean][] = [
    ['55P03', 'LOCK_TIMEOUT', true],
    ['40P01', 'DEADLOCK', true],
    ['40001', 'SERIALIZATION', true],
    ['57014', 'STATEMENT_TIMEOUT', true],
    ['PGG01', 'AUDIT_IMMUTABLE', false],
    ['PGG02', 'PROTOCOL_GUARD', false],
    ['PGG03', 'TRANSITION_GUARD', false],
    ['42501', 'PERMISSION_DENIED', false],
    ['08006', 'CONNECTION_LOST', true],
    ['57P01', 'CONNECTION_LOST', true],
    ['ECONNRESET', 'CONNECTION_LOST', true],
    ['23505', 'DETERMINISTIC', false],
    ['22P02', 'DETERMINISTIC', false],
    ['XX000', 'UNKNOWN', false],
  ];
  it.each(cases)('%s maps to %s', (code, kind, transient) => {
    expect(classifyDbError({ code })).toEqual({ kind, transient });
  });
  it('maps a pool checkout timeout', () => {
    expect(classifyDbError(new Error('timeout exceeded when trying to connect'))).toEqual({ kind: 'POOL_TIMEOUT', transient: true });
  });
  it('does not treat a connection loss as an authorization or deterministic failure', () => {
    const k = classifyDbError({ message: 'Connection terminated unexpectedly' }).kind;
    expect(['CONNECTION_LOST']).toContain(k);
  });
});
