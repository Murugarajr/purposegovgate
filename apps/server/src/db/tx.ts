import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type Transaction } from 'kysely';
import { recordIfAuditModification } from '../audit/rejection';
import type { Db } from './pool';
import type { Database } from './types';

/** Constant key of the governance lock L1 (design 3.2.3). The guard trigger in migration 0002 hard-codes the same key. */
export const GOV_LOCK_KEY = 5201;

export type Trx = Transaction<Database>;
export type LockMode = 'shared' | 'exclusive';
export type ExecutionKind = 'intake' | 'commit' | 'close' | 'reserve' | 'result' | 'release' | 'decide' | 'sweep' | 'export' | 'suspension_request' | 'monitor' | 'alert_status' | 'start';
export type TimeoutProfile = 'execution' | 'governance' | 'maintenance';

/** Bounded waits per design 3.2.5. */
export const TIMEOUTS: Record<TimeoutProfile, { lock: string; statement: string }> = {
  execution: { lock: '2s', statement: '5s' },
  governance: { lock: '5s', statement: '15s' },
  maintenance: { lock: '30s', statement: '60s' },
};

/**
 * Marks an error that was thrown after the transaction body finished, that is, while COMMIT was in flight. Such an error is
 * ambiguous when it is a connection failure: the transaction may or may not have committed (R31.8, design 3.6).
 */
export const COMMIT_PHASE = Symbol('pggCommitPhase');
export const isCommitPhaseError = (err: unknown): boolean => !!err && typeof err === 'object' && (err as Record<symbol, unknown>)[COMMIT_PHASE] === true;
/**
 * Set on an error that was raised while the transaction was acquiring L1 itself (a `55P03` there means "a governance or execution
 * transaction held L1 too long"). A `55P03` raised later, for instance while waiting for a request row (L2), does NOT carry this
 * mark, so it is never reported as a governance-lock timeout (design 3.2.6).
 */
export const L1_PHASE = Symbol('pggL1Phase');
export const isL1AcquisitionTimeout = (err: unknown): boolean =>
  !!err && typeof err === 'object' && (err as Record<symbol, unknown>)[L1_PHASE] === true && (err as { code?: string }).code === '55P03';

interface GovernedContext {
  mode: LockMode;
  kind: string;
}
const storage = new AsyncLocalStorage<GovernedContext>();

export class NestedGovernedTransactionError extends Error {
  constructor() {
    super('a governed transaction is already active; governed transactions must not be nested (design 3.2.1)');
    this.name = 'NestedGovernedTransactionError';
  }
}

/** Mode of the governed transaction running in this async context, if any. */
export const currentGovernedContext = (): GovernedContext | undefined => storage.getStore();

/** The model adapter calls this before any network I/O: no database transaction may be open across a provider call (R32.3). */
export function assertNoGovernedTransaction(): void {
  if (storage.getStore()) throw new Error('network call attempted inside a governed transaction');
}

async function runGoverned<T>(
  db: Db,
  mode: LockMode,
  kind: string,
  profile: TimeoutProfile,
  fn: (trx: Trx) => Promise<T>,
): Promise<T> {
  if (storage.getStore()) throw new NestedGovernedTransactionError();
  let bodyDone = false;
  let phase = 'setup' as 'setup' | 'l1' | 'body'; // assigned inside the transaction callback
  try {
    return await storage.run({ mode, kind }, () =>
      db
        .transaction()
        .setIsolationLevel('read committed') // required: every governance read must run after the lock grant (design 3.2.2)
        .execute(async (trx) => {
          const t = TIMEOUTS[profile];
          await sql`select set_config('lock_timeout', ${t.lock}, true), set_config('statement_timeout', ${t.statement}, true)`.execute(trx);
          // L1 is always the first locking statement, and its mode never changes inside the transaction (no upgrades).
          phase = 'l1';
          if (mode === 'shared') await sql`select pg_advisory_xact_lock_shared(${GOV_LOCK_KEY})`.execute(trx);
          else await sql`select pg_advisory_xact_lock(${GOV_LOCK_KEY})`.execute(trx);
          phase = 'body';
          const result = await fn(trx);
          bodyDone = true;
          return result;
        }),
    );
  } catch (err) {
    if (bodyDone && err && typeof err === 'object') (err as Record<symbol, unknown>)[COMMIT_PHASE] = true;
    if (phase === 'l1' && err && typeof err === 'object') (err as Record<symbol, unknown>)[L1_PHASE] = true;
    // The transaction has fully rolled back here. If it failed because it tried to modify an Audit Event, append a sanitized
    // rejection event in a fresh transaction (R16.2). This never throws, and the original error is always rethrown unchanged.
    await recordIfAuditModification(db, err, kind);
    throw err;
  }
}
/** Execution path: takes L1 in SHARED mode. Used by intake, commit points, reservations, releases and approval decisions. */
export const withExecutionTx = <T>(db: Db, kind: ExecutionKind, fn: (trx: Trx) => Promise<T>): Promise<T> =>
  runGoverned(db, 'shared', kind, 'execution', fn);

/** Governance mutation: takes L1 in EXCLUSIVE mode, so no execution-path transaction is in flight while it runs. */
export const withGovernanceTx = <T>(
  db: Db,
  fn: (trx: Trx) => Promise<T>,
  opts: { profile?: TimeoutProfile } = {},
): Promise<T> => runGoverned(db, 'exclusive', 'govern', opts.profile ?? 'governance', fn);

/** Startup assertion: governed transactions must really run at READ COMMITTED (design 3.2.2). */
export async function assertReadCommitted(db: Db): Promise<void> {
  const level = await withExecutionTx(db, 'intake', async (trx) => {
    const r = await sql<{ transaction_isolation: string }>`show transaction_isolation`.execute(trx);
    return r.rows[0]?.transaction_isolation;
  });
  if (level !== 'read committed') throw new Error(`governed transactions must run at READ COMMITTED, got ${level}`);
}
