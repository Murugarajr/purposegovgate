import { insertAudit } from './audit';
import type { Db } from '../db/pool';

/**
 * R16.2: an attempt to modify or delete an Audit Event through the System is rejected and recorded as a new Audit Event.
 *
 * Scope: application-observed attempts, meaning a statement issued by this application's database layer. The database
 * already rejects the statement (the application role holds no UPDATE or DELETE privilege, and a trigger rejects it for any
 * role). This module adds the record: after the failed transaction has fully rolled back, it appends a sanitized event in a
 * fresh transaction using the same insertion control as every other audit event. It never widens a privilege, and it uses
 * only the connection pool that already failed (the application role). It does NOT see direct SQL run outside the
 * application; see docs/implementation-notes.md, "R16.2".
 */

export type AuditStatementVerb = 'UPDATE' | 'DELETE' | 'TRUNCATE' | 'INSERT' | 'SELECT' | 'OTHER';

/** Set on a database error by the pool's error hook, so a permission error can be told apart by the statement that caused it. */
export const STATEMENT_VERB = Symbol('pggStatementVerb');

export function verbOfSql(text: string): AuditStatementVerb {
  const m = /^\s*(update|delete|truncate|insert|select|with)\b/i.exec(text);
  const v = m?.[1]?.toUpperCase();
  if (v === 'WITH') return /\b(update|delete)\b/i.test(text) ? (/\bdelete\b/i.test(text) ? 'DELETE' : 'UPDATE') : 'OTHER';
  return (v as AuditStatementVerb | undefined) ?? 'OTHER';
}

export function tagStatement(err: unknown, sqlText: string): void {
  if (err && typeof err === 'object') (err as Record<symbol, unknown>)[STATEMENT_VERB] = verbOfSql(sqlText);
}

export interface RejectedAttempt {
  operation: 'UPDATE' | 'DELETE' | 'TRUNCATE';
  sqlstate: string;
}

/**
 * Decides whether a database error is a rejected modification of audit_events. Deliberately strict: a revoked INSERT or SELECT
 * on audit_events is an audit-write failure (R16.5), not a modification attempt, and is never classified here.
 */
export function classifyAuditModification(err: unknown): RejectedAttempt | null {
  const e = err as { code?: string; message?: string } | null;
  if (!e || typeof e !== 'object') return null;
  const message = String(e.message ?? '');
  if (!/\baudit_events\b/.test(message)) return null;
  const verb = (err as Record<symbol, AuditStatementVerb | undefined>)[STATEMENT_VERB];
  if (e.code === 'PGG01') {
    const named = /: (UPDATE|DELETE|TRUNCATE) is not permitted/.exec(message)?.[1] as RejectedAttempt['operation'] | undefined;
    const op = named ?? (verb === 'UPDATE' || verb === 'DELETE' || verb === 'TRUNCATE' ? verb : undefined);
    return op ? { operation: op, sqlstate: 'PGG01' } : null;
  }
  if (e.code === '42501' && (verb === 'UPDATE' || verb === 'DELETE' || verb === 'TRUNCATE')) {
    return { operation: verb, sqlstate: '42501' };
  }
  return null;
}

/** Operational evidence sink. It must never throw, never write to the database, and never log SQL text, values or messages. */
export interface RejectionLogger {
  error(fields: Record<string, unknown>, message: string): void;
}
const fallbackLogger: RejectionLogger = {
  error: (fields, message) => process.stderr.write(`${JSON.stringify({ level: 50, time: Date.now(), ...fields, msg: message })}\n`),
};
const loggers = new WeakMap<object, RejectionLogger>();
export const registerRejectionLogger = (db: Db, logger: RejectionLogger): void => void loggers.set(db, logger);

export interface RecordResult {
  recorded: boolean;
}

/**
 * Appends the rejection event. Never throws and never changes the outcome of the rejected operation: the caller rethrows the
 * original error whether or not this succeeds. If the append fails, the failure is reported once through the operational
 * logger, in sanitized form, and the result says plainly that nothing was recorded. The failure path writes nothing to the
 * database, so a failing rejection write cannot trigger another rejection write.
 */
export async function recordAuditModificationRejected(db: Db, attempt: RejectedAttempt, transactionKind: string): Promise<RecordResult> {
  try {
    // Attribution: an internal attempt has no authenticated human actor, so it is recorded as the application itself. No user
    // identity is ever guessed or filled in. A future path that lets a user originate a modification attempt (R16.1 says the
    // System offers none) must pass that user's TRUSTED, authenticated identity (never one taken from request input) into this
    // function, and the event must then name that actor. Until then, `application` is the only truthful value.
    await insertAudit(db, {
      actorId: 'application',
      actorType: 'SYSTEM',
      action: 'AUDIT_MODIFICATION_REJECTED',
      resourceType: 'AUDIT_EVENTS',
      resourceId: 'audit_events',
      payload: {
        attempted_operation: attempt.operation,
        rejected_by: attempt.sqlstate === 'PGG01' ? 'append-only trigger' : 'missing privilege',
        sqlstate: attempt.sqlstate,
        transaction_kind: transactionKind,
        outcome: 'rejected; the transaction was rolled back; no audit row was changed',
      },
    });
    return { recorded: true };
  } catch (cause) {
    try {
      (loggers.get(db) ?? fallbackLogger).error(
        {
          event: 'audit_rejection_not_recorded',
          attempted_operation: attempt.operation,
          sqlstate: attempt.sqlstate,
          write_failure_sqlstate: (cause as { cause?: { code?: string } } | null)?.cause?.code ?? null,
        },
        'an audit modification attempt was rejected, but its rejection event could NOT be recorded',
      );
    } catch {
      /* evidence is best effort here; the rejection itself already stands */
    }
    return { recorded: false };
  }
}

/** For the transaction runner: called after rollback with whatever the transaction threw. Never throws. */
export async function recordIfAuditModification(db: Db, err: unknown, transactionKind: string): Promise<void> {
  const attempt = classifyAuditModification(err);
  if (attempt) await recordAuditModificationRejected(db, attempt, transactionKind);
}
