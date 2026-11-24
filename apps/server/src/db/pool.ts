import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { registerRejectionLogger, tagStatement, type RejectionLogger } from '../audit/rejection';
import type { Database } from './types';
export type Db = Kysely<Database>;
export interface CreateDbOptions {
  max?: number;
  /** Receives sanitized evidence when a rejected audit-modification attempt could not be recorded (R16.2). */
  logger?: RejectionLogger;
}
/**
 * pg-pool's own `error` listener sits on a client only while it is idle: checkout removes it and release puts it back (pg-pool `_acquireClient`
 * and `_release`), and neither node-postgres nor Kysely adds another. When the server ends a connection that is checked out (for example
 * `idle_in_transaction_session_timeout`), pg rejects the active query and also emits `error` on the client. With no listener Node rethrows that
 * event and the process exits.
 *
 * This keeps one listener on the client for as long as the connection lives, and it only stops the emit from throwing. It does not hide the
 * failure: the statement that was running, or the next one on that client (pg answers it with "not queryable"), rejects and the governed
 * transaction rolls back or fails as before. A dead client is not reused, because pg-pool drops a client whose `_queryable` is false when it is
 * released, and Kysely releases it with `discard` after a failed ROLLBACK.
 *
 * pg-pool emits `connect` once per physical connection, so the listener is attached once.
 */
export function guardCheckedOutClients(pool: pg.Pool): void {
  pool.on('connect', (client) => {
    client.on('error', () => {
      /* the failure reaches the caller through the query that was running or the next one; the client is discarded on release */
    });
  });
}
const pools = new WeakMap<Db, pg.Pool>();
/**
 * The pool's connection counts, for job-failure and heartbeat log lines: they tell a wait for a pooled client apart from a slow
 * new connection. Three integers only. Undefined for a Db not made by `createDb`.
 */
export function poolCounts(db: Db): { total: number; idle: number; waiting: number } | undefined {
  const pool = pools.get(db);
  return pool ? { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } : undefined;
}
/** Pool checkout waits at most 3 s (design 3.2.5). Idle-client and checked-out-client errors must not crash the process. */
export function createDb(connectionString: string, opts: CreateDbOptions = {}): Db {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10, connectionTimeoutMillis: 3000 });
  pool.on('error', () => {
    /* an idle client was dropped; the next checkout reconnects */
  });
  guardCheckedOutClients(pool);
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
    // Only the statement type is kept, so a permission error can be told apart by what was attempted. SQL parameters are never read.
    log: (event) => {
      if (event.level === 'error') tagStatement(event.error, event.query.sql);
    },
  });
  if (opts.logger) registerRejectionLogger(db, opts.logger);
  pools.set(db, pool);
  return db;
}
