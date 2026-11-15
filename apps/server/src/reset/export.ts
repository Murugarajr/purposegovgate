import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fsyncSync, linkSync, openSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import { BUNDLE_LABEL, outcomeState } from '../export/evidence';
import { ResetRefused } from './guards';
import { readChecklist, type Checklist } from './quiescence';
// The reset export (task 27.2, design 8.2 and 8.5, S6 amendment 4): a redacted, versioned summary of the environment taken after Quiescence and before teardown.
//
// WHAT IT IS NOT. It is not a set of evidence bundles. A bundle (`buildEvidenceBundle`) reads stored model output and is built by the application role; the operator role has no grant on
// `model_outputs`, `late_results`, sessions, requester references or idempotency mappings, and no grant on the Material Parameters or the request digest. This document is built from the
// operator's read grants only, so it CANNOT contain any of them. It lists, per request: status, identifiers, outcome label, attempts, decisions, approvals and receipts' existence.
// It lists audit events WITHOUT their payload. It is a synthetic internal record, not a legal or compliance record, and the operator is told so inside the file.

export const RESET_EXPORT_FORMAT = 'reset-export/1';
const NOTES = [
  'Every DISPATCHED request has an unrecorded outcome (outcome_state IN_FLIGHT): the server that would have recorded it was stopped. OUTCOME_UNKNOWN requests are labelled UNKNOWN. Neither is proof that the provider did or did not act.',
  'Not included: Material Parameters, request digests, stored model output, late results, requester references, idempotency keys, sessions, credentials, and the payload of audit events.',
  'Audit history before the reset does not survive teardown. This file is the only record of it, is not tamper-proof, and carries no signature.',
];

interface ExportInput {
  operatorId: string;
  now: Date;
}
export interface ResetExport {
  document: Record<string, unknown>;
  requestCount: number;
  auditEventCount: number;
}

/** Builds the document inside the caller's governance transaction (a consistent view: no commit point is open and nothing new is admitted). Never throws on empty tables. */
export async function buildResetExport(trx: Trx, input: ExportInput): Promise<ResetExport & { checklist: Checklist }> {
  const checklist = await readChecklist(trx);
  const requests = (await sql<{
    id: string; status: string; action_class: string; action_type: string; resource_type: string; resource_id: string; operation: string; primary_reason_code: string | null;
    correlation_id: string; created_at: Date; dispatched_at: Date | null; has_receipt: boolean;
  }>`
    select r.id, r.status, r.action_class, r.action_type, r.resource_type, r.resource_id, r.operation, r.primary_reason_code, r.correlation_id, r.created_at, r.dispatched_at,
      exists (select 1 from operation_receipts o where o.request_id = r.id) as has_receipt
    from action_requests r order by r.created_at, r.id`.execute(trx)).rows;
  const attempts = (await sql<{ request_id: string; attempt_id: string; kind: string; outcome: string; created_at: Date }>`
    select request_id, attempt_id, kind, outcome, created_at from execution_attempts order by created_at, attempt_id`.execute(trx)).rows;
  const decisions = (await sql<{ request_id: string; kind: string; decision: string; primary_code: string | null; policy_version: string; decided_by: string; created_at: Date }>`
    select request_id, kind, decision, primary_code, policy_version, decided_by, created_at from decisions order by created_at, id`.execute(trx)).rows;
  const tasks = (await sql<{ request_id: string; id: string; required_role: string; status: string; invalidation_reason: string | null; decided_at: Date | null }>`
    select request_id, id, required_role, status, invalidation_reason, decided_at from approval_tasks order by created_at, id`.execute(trx)).rows;
  const leases = (await sql<{ request_id: string; released_at: Date | null }>`select request_id, released_at from dispatch_leases`.execute(trx)).rows;
  const audits = (await sql<{ seq: string; event_id: string; ts: Date; actor_id: string; actor_type: string; action: string; resource_type: string; resource_id: string; request_id: string | null; decision: string | null; reason_code: string | null }>`
    select seq::text as seq, event_id, ts, actor_id, actor_type, action, resource_type, resource_id, request_id, decision, reason_code from audit_events order by seq`.execute(trx)).rows;
  const by = <T extends { request_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.request_id, [...(m.get(r.request_id) ?? []), r]);
    return m;
  };
  const a = by(attempts);
  const d = by(decisions);
  const t = by(tasks);
  const l = new Map(leases.map((x) => [x.request_id, x]));
  const document = {
    format: RESET_EXPORT_FORMAT,
    label: BUNDLE_LABEL,
    notes: NOTES,
    generated_at_utc: input.now.toISOString(),
    taken_by_operator: input.operatorId,
    environment: { generation: checklist.generation, mode: checklist.mode, reset_phase: checklist.phase },
    quiescence: {
      quiescent: checklist.quiescent,
      dispatched_requests: checklist.dispatched.length,
      outcome_unknown_requests: checklist.outcomeUnknown,
      result_recorded_pending_release: checklist.resultRecordedPendingRelease,
    },
    counts: { requests: requests.length, audit_events: audits.length },
    requests: requests.map((r) => ({
      request_id: r.id,
      status: r.status,
      action_class: r.action_class,
      action_type: r.action_type,
      resource_type: r.resource_type,
      resource_id: r.resource_id,
      operation: r.operation,
      primary_reason_code: r.primary_reason_code,
      correlation_id: r.correlation_id,
      created_at: r.created_at.toISOString(),
      dispatched_at: r.dispatched_at?.toISOString() ?? null,
      outcome_state: outcomeState(r.status, r.has_receipt, r.action_class),
      outcome_note: r.status === 'DISPATCHED' ? 'unrecorded outcome' : r.status === 'OUTCOME_UNKNOWN' ? 'unknown outcome' : undefined,
      receipt_recorded: r.has_receipt,
      lease: l.has(r.id) ? { released: l.get(r.id)!.released_at !== null } : null,
      attempts: (a.get(r.id) ?? []).map((x) => ({ attempt_id: x.attempt_id, kind: x.kind, outcome: x.outcome, created_at: x.created_at.toISOString() })),
      decisions: (d.get(r.id) ?? []).map((x) => ({ kind: x.kind, decision: x.decision, primary_code: x.primary_code, policy_version: x.policy_version, decided_by: x.decided_by, created_at: x.created_at.toISOString() })),
      approval_tasks: (t.get(r.id) ?? []).map((x) => ({ task_id: x.id, required_role: x.required_role, status: x.status, invalidation_reason: x.invalidation_reason, decided_at: x.decided_at?.toISOString() ?? null })),
    })),
    audit_events: audits.map((e) => ({
      seq: e.seq, event_id: e.event_id, at: e.ts.toISOString(), actor_id: e.actor_id, actor_type: e.actor_type, action: e.action, resource_type: e.resource_type, resource_id: e.resource_id,
      request_id: e.request_id, decision: e.decision, reason_code: e.reason_code,
    })),
  };
  return { document, requestCount: requests.length, auditEventCount: audits.length, checklist };
}

export interface WrittenExport {
  sha256: string;
  bytes: number;
  /** Removes the file again; used when the phase change that records it fails. */
  discard(): void;
}
/**
 * Writes `text` to `target` (already validated by `assertExportPath`) so that it appears complete or not at all and never replaces anything: a temporary file in the same directory (mode 0600,
 * created exclusively), flushed, then hard-linked to the final name, which fails if that name exists, then the temporary name is removed.
 */
export function writeExportFile(target: string, text: string): WrittenExport {
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  const data = Buffer.from(text, 'utf8');
  let fd: number;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (err) {
    throw new ResetRefused('EXPORT_WRITE_FAILED', `the export could not be written: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  try {
    let off = 0;
    while (off < data.length) off += writeSync(fd, data, off);
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    unlinkSync(tmp);
    throw new ResetRefused('EXPORT_WRITE_FAILED', `the export could not be written: ${(err as Error).message}`);
  }
  closeSync(fd);
  try {
    linkSync(tmp, target);
  } catch (err) {
    unlinkSync(tmp);
    throw new ResetRefused('EXPORT_WRITE_FAILED', (err as NodeJS.ErrnoException).code === 'EEXIST' ? 'the export file appeared while writing; an export never overwrites' : `the export could not be placed: ${(err as Error).message}`);
  }
  unlinkSync(tmp);
  return { sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length, discard: () => { try { unlinkSync(target); } catch { /* already gone */ } } };
}
