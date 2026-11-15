import { sql } from 'kysely';
import { DeterministicOperationError } from '../db/errors';
import type { Trx } from '../db/tx';

/**
 * Registry of the Local Governed Write operations the server can perform. Everything about a write comes from this table,
 * never from request text: the tool name selects the operation, the fixture table is fixed, and only the listed parameter
 * keys are known. A parameter key that is not listed here cannot be shown to an approver (R12.19).
 *
 * S2 has one entry. Table and column names are constants, so nothing here can be steered by input (SQL injection safe).
 */
export interface LocalWrite {
  toolName: string;
  operationType: string; // value recorded on the Operation Receipt
  fixtureTable: 'refund_requests_demo' | 'customer_messages_demo';
  /** Parameter keys the operation uses, with their classification for approval display (R17). */
  parameters: Record<string, 'PUBLIC' | 'INTERNAL'>;
  /** Parameter that names the authorized synthetic target shown on the receipt. */
  targetParameter: string;
}

export const LOCAL_WRITES: Record<string, LocalWrite> = {
  refund_request_tool: {
    toolName: 'refund_request_tool',
    operationType: 'REFUND_REQUEST',
    fixtureTable: 'refund_requests_demo',
    parameters: { amount_minor: 'INTERNAL', currency: 'INTERNAL', target_id: 'INTERNAL' },
    targetParameter: 'target_id',
  },
  // R28: the Demonstration Outbox. A local write of explicitly submitted draft text to a fixture table; nothing is ever sent.
  publish_message_tool: {
    toolName: 'publish_message_tool',
    operationType: 'PUBLISH_TO_DEMO_OUTBOX',
    fixtureTable: 'customer_messages_demo',
    parameters: { message: 'INTERNAL', destination: 'INTERNAL' },
    targetParameter: 'destination',
  },
};

export const localWriteFor = (toolName: string | null | undefined): LocalWrite | undefined =>
  toolName ? LOCAL_WRITES[toolName] : undefined;

/** The known parameter keys of a hosted operation, with their classification for approval display. Synthetic ticket fields are INTERNAL (S4 amendment D2). */
export const HOSTED_PARAMETERS: Record<string, Record<string, 'PUBLIC' | 'INTERNAL'>> = {
  draft_response_tool: { ticket_id: 'INTERNAL', ticket_subject: 'INTERNAL', ticket_summary: 'INTERNAL', instructions: 'INTERNAL' },
};
/** The parameter keys an approver may see for a registered Tool (local write or hosted operation), with their classification. */
export const operationParameters = (toolName: string | null | undefined): Record<string, 'PUBLIC' | 'INTERNAL'> | undefined =>
  toolName ? LOCAL_WRITES[toolName]?.parameters ?? HOSTED_PARAMETERS[toolName] : undefined;
/** True when every parameter can be displayed to an approver: known keys classified PUBLIC or INTERNAL only. */
export function parametersVisible(parameters: Record<string, 'PUBLIC' | 'INTERNAL'> | undefined, params: Record<string, string>): boolean {
  if (!parameters) return false;
  return Object.keys(params).every((k) => parameters[k] === 'PUBLIC' || parameters[k] === 'INTERNAL');
}

/**
 * Applies the local effect inside the caller's transaction. A statement the database rejects for reasons that will fail
 * again (a CHECK, a NOT NULL, a malformed number) is a deterministic failure (R31.5, R31.11). A lock, deadlock or connection
 * problem is not, and propagates unchanged so the caller can treat it as transient.
 */
export async function applyLocalWrite(trx: Trx, write: LocalWrite, requestId: string, params: Record<string, string>): Promise<void> {
  try {
    if (write.fixtureTable === 'refund_requests_demo') {
      await sql`
        insert into refund_requests_demo (request_id, amount_minor, currency, target_id)
        values (${requestId}, ${params.amount_minor ?? null}::bigint, ${params.currency ?? null}, ${params[write.targetParameter] ?? null})
      `.execute(trx);
    } else {
      // The text is a bound parameter and is stored as plain text. synthetic is true and delivered is false by table constraint.
      await sql`insert into customer_messages_demo (request_id, body) values (${requestId}, ${params.message ?? null})`.execute(trx);
    }
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    if (/^(22|23)/.test(code)) throw new DeterministicOperationError('local write rejected by the fixture constraints', err);
    throw err;
  }
}
