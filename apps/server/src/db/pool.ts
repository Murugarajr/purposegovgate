import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './types';

export type Db = Kysely<Database>;

/** Pool checkout waits at most 3 s (design 3.2.5). Idle-client errors must not crash the process. */
export function createDb(connectionString: string, opts: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10, connectionTimeoutMillis: 3000 });
  pool.on('error', () => {
    /* an idle client was dropped; the next checkout reconnects */
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
