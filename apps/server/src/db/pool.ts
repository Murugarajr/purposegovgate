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
/** Pool checkout waits at most 3 s (design 3.2.5). Idle-client errors must not crash the process. */
export function createDb(connectionString: string, opts: CreateDbOptions = {}): Db {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10, connectionTimeoutMillis: 3000 });
  pool.on('error', () => {
    /* an idle client was dropped; the next checkout reconnects */
  });
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
    // Only the statement type is kept, so a permission error can be told apart by what was attempted. SQL parameters are never read.
    log: (event) => {
      if (event.level === 'error') tagStatement(event.error, event.query.sql);
    },
  });
  if (opts.logger) registerRejectionLogger(db, opts.logger);
  return db;
}
