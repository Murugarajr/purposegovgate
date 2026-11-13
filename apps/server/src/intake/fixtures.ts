import { sql } from 'kysely';
import { DeterministicOperationError } from '../db/errors';
import type { Trx } from '../db/tx';

/**
 * Local Governed Reads read only these fixtures, through identifier whitelists. Column and table names never come
 * from request text (SQL injection safe), and hr_records_demo has no reader at all.
 */
const READABLE: Record<string, { table: string; key: string; columns: readonly string[] }> = {
  support_tickets_demo: {
    table: 'support_tickets_demo',
    key: 'ticket_id',
    columns: ['ticket_id', 'subject', 'status', 'summary', 'customer_email'],
  },
  product_kb_demo: { table: 'product_kb_demo', key: 'article_id', columns: ['article_id', 'title', 'body'] },
};

export const MAX_RECORDS = 50;

export type FixtureReader = (
  trx: Trx,
  datasetName: string,
  fields: readonly string[],
  recordId: string | undefined,
) => Promise<Record<string, unknown>[]>;

export const readFixture: FixtureReader = async (trx, datasetName, fields, recordId) => {
  const def = READABLE[datasetName];
  if (!def) throw new DeterministicOperationError(`no reader for dataset ${datasetName}`);
  const bad = fields.filter((f) => !def.columns.includes(f));
  if (bad.length > 0 || fields.length === 0) throw new DeterministicOperationError('requested fields are not readable');
  const cols = sql.join(fields.map((f) => sql.ref(f)));
  const where = recordId === undefined ? sql`` : sql`where ${sql.ref(def.key)} = ${recordId}`;
  const r = await sql<Record<string, unknown>>`select ${cols} from ${sql.table(def.table)} ${where} order by ${sql.ref(def.key)} limit ${MAX_RECORDS}`.execute(trx);
  return r.rows;
};
