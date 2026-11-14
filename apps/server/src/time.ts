import { sql } from 'kysely';
import type { Db } from './db/pool';
import type { Trx } from './db/tx';

/**
 * Server time (R31.15). Every expiry, validity and window check uses this and never a client-supplied timestamp.
 *
 * In production nothing passes a clock, so time is PostgreSQL's `now()`: the start time of the current transaction. A caller
 * (the tests) may inject a clock to place time exactly before, at, or after a boundary. That is the only reason the parameter
 * exists. It is a server-side seam, never reachable from a request.
 */
export type Clock = () => Date;

export async function serverNow(q: Trx | Db, clock?: Clock): Promise<Date> {
  if (clock) return clock();
  return (await sql<{ now: Date }>`select now() as now`.execute(q)).rows[0]!.now;
}
