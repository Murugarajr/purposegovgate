import { sql } from 'kysely';
import type { Db } from '../db/pool';
import { withExecutionTx, type ExecutionKind, type Trx } from '../db/tx';
// The read side runs as a narrower database role (migration 0007, design S5 amendment 6). `pgg_app` is NOINHERIT and a member of `pgg_view`, so
// `SET LOCAL ROLE pgg_view` is the only way to use it. Inside such a transaction the database itself refuses any query on the stored model output
// (model_outputs, late_results), credentials, session or requester references, Material Parameters and request digests. An import rule cannot stop raw SQL,
// this can. The role switch lasts for the transaction only.
export const VIEW_ROLE = 'pgg_view';
const useViewRole = (trx: Trx) => sql`set local role ${sql.id(VIEW_ROLE)}`.execute(trx);
/** One consistent snapshot as the view role, with no governance lock: a read that changes nothing and authorizes nothing. */
export async function withViewRead<T>(db: Db, fn: (q: Trx) => Promise<T>): Promise<T> {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (trx) => {
      await sql`select set_config('statement_timeout', '5s', true), set_config('lock_timeout', '2s', true)`.execute(trx);
      await useViewRole(trx);
      return fn(trx);
    });
}
/** A write transaction as the view role: shared L1 like every execution-path transaction, then the narrower role. Used by the monitor and the Alert status route. */
export function withViewWrite<T>(db: Db, kind: ExecutionKind, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return withExecutionTx(db, kind, async (trx) => {
    await useViewRole(trx);
    return fn(trx);
  });
}
