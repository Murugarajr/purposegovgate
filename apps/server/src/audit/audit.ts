import { redactSecrets, uuidv7 } from '@pgg/core';
import { sql } from 'kysely';
import type { Db } from '../db/pool';
import type { Trx } from '../db/tx';

export class AuditWriteError extends Error {
  constructor(readonly cause: unknown) {
    super('audit evidence could not be written');
    this.name = 'AuditWriteError';
  }
}

export interface AuditInput {
  actorId: string;
  actorType: 'AGENT' | 'USER' | 'SYSTEM';
  action: string;
  resourceType: string;
  resourceId: string;
  requestId?: string | null;
  decision?: string | null;
  reasonCode?: string | null;
  findings?: unknown;
  correlationId?: string | null;
  policyVersion?: string | null;
  payload?: Record<string, unknown>;
  generation?: string | null;
}

/**
 * Inserts one Audit Event inside the caller's transaction. Payloads and findings are redacted before storage (R17.1).
 * A failure throws AuditWriteError so the enclosing transaction rolls back and nothing executes (R16.5, R16.11).
 */
export async function insertAudit(trx: Trx | Db, e: AuditInput): Promise<{ eventId: string; seq: string }> {
  const eventId = uuidv7();
  try {
    const row = await (trx as Trx)
      .insertInto('audit_events')
      .values({
        event_id: eventId,
        actor_id: e.actorId,
        actor_type: e.actorType,
        action: e.action,
        resource_type: e.resourceType,
        resource_id: e.resourceId,
        request_id: e.requestId ?? null,
        decision: e.decision ?? null,
        reason_code: e.reasonCode ?? null,
        findings: e.findings === undefined ? null : JSON.stringify(redactSecrets(e.findings)),
        correlation_id: e.correlationId ?? null,
        policy_version: e.policyVersion ?? null,
        payload_summary: JSON.stringify(redactSecrets(e.payload ?? {})),
        environment_generation: e.generation ?? null,
      })
      .returning(['seq'])
      .executeTakeFirstOrThrow();
    return { eventId, seq: row.seq };
  } catch (err) {
    throw new AuditWriteError(err);
  }
}

/**
 * Records a rejection that created no persisted state (R15.13). It runs outside any governed transaction, and when the audit
 * store is unwritable the attempt can go unrecorded (R10.12). Returns whether the event was written.
 */
export async function bestEffortAudit(db: Db, e: AuditInput): Promise<boolean> {
  try {
    await insertAudit(db, e);
    return true;
  } catch {
    return false;
  }
}

/** Test and operator helper: counts audit rows without exposing them. */
export async function countAuditEvents(db: Db): Promise<number> {
  const r = await sql<{ n: string }>`select count(*)::text as n from audit_events`.execute(db);
  return Number(r.rows[0]?.n ?? 0);
}
