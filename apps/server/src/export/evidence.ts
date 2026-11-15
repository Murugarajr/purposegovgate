import { explain } from '@pgg/core';
import { admittedNow } from '../admission';
import { redactSecrets } from '@pgg/core';
import { sql } from 'kysely';
import { insertAudit } from '../audit/audit';
import type { Db } from '../db/pool';
import { withExecutionTx, type Trx } from '../db/tx';
import { operationParameters } from '../intake/local-writes';

export const BUNDLE_VERSION = 'evidence-bundle/1';
export const BUNDLE_LABEL =
  'Synthetic internal governance evidence record. It is not a legal or compliance certification, and it contains only synthetic demonstration data.';
export const DIGEST_NOTE =
  'The request digest is a keyed HMAC-SHA-256 over the canonical Material Parameters. The key is never exported, and the digest cannot be recomputed from the redacted content in this bundle.';
export const EXPORT_ROLES = new Set(['Auditor', 'Administrator']);

export type OutcomeState = 'COMPLETED' | 'NOT_EXECUTED' | 'IN_FLIGHT' | 'UNKNOWN' | 'NOT_RECORDED';

/** R19.7: DISPATCHED, OUTCOME_UNKNOWN and "not recorded" outcomes are marked explicitly, never omitted. */
export function outcomeState(status: string, hasReceipt: boolean, actionClass: string): OutcomeState {
  if (status === 'EXECUTED') return actionClass === 'LOCAL_WRITE' && !hasReceipt ? 'NOT_RECORDED' : 'COMPLETED';
  if (status === 'DISPATCHED') return 'IN_FLIGHT';
  if (status === 'OUTCOME_UNKNOWN') return 'UNKNOWN';
  if (['AWAITING_APPROVAL', 'AUTHORIZED', 'BLOCKED_PENDING_REVIEW', 'RESULT_RECORDED'].includes(status)) return 'NOT_EXECUTED';
  return 'NOT_EXECUTED';
}

export interface ExportActor {
  id: string;
  displayName: string;
  roles: string[];
}

/** Builds the bundle inside the caller's transaction. Returns null when the request does not exist. */
export async function buildEvidenceBundle(trx: Trx, requestId: string, actor: ExportActor): Promise<Record<string, unknown> | null> {
  const r = await trx.selectFrom('action_requests').selectAll().where('id', '=', requestId).executeTakeFirst();
  if (!r) return null;
  const [agent, requester, tool, dataset, decisions, task, approval, receipt, events] = await Promise.all([
    trx.selectFrom('agents').select(['name', 'version']).where('id', '=', r.agent_id).executeTakeFirst(),
    r.requester_account_id ? trx.selectFrom('accounts').select('display_name').where('id', '=', r.requester_account_id).executeTakeFirst() : undefined,
    trx.selectFrom('tools').select('name').where('id', '=', r.resource_id).executeTakeFirst(),
    trx.selectFrom('datasets').select('name').where('id', '=', r.resource_id).executeTakeFirst(),
    trx.selectFrom('decisions').selectAll().where('request_id', '=', r.id).orderBy('created_at').orderBy('kind').execute(),
    trx.selectFrom('approval_tasks').selectAll().where('request_id', '=', r.id).executeTakeFirst(),
    trx.selectFrom('approvals').selectAll().where('request_id', '=', r.id).executeTakeFirst(),
    trx.selectFrom('operation_receipts').selectAll().where('request_id', '=', r.id).executeTakeFirst(),
    sql<{ seq: string; event_id: string; ts: Date; actor_id: string; actor_type: string; action: string; decision: string | null; reason_code: string | null; policy_version: string | null; findings: unknown; payload_summary: unknown }>`
      select seq::text, event_id, ts, actor_id, actor_type, action, decision, reason_code, policy_version, findings, payload_summary
      from audit_events where request_id = ${r.id} order by audit_events.seq`.execute(trx).then((x) => x.rows),
  ]);
  const material = r.material_params as { params?: Record<string, string> };
  const known = operationParameters(tool?.name);
  // R19.7: a hosted operation's metadata only. The stored output, its text and any provider body are NEVER part of a bundle (R32.15, design 6.1 step 5).
  const hosted =
    r.action_class !== 'HOSTED'
      ? null
      : {
          attempts: (await trx.selectFrom('execution_attempts').select(['attempt_id', 'outcome', 'dispatch_attempt_id', 'created_at']).where('request_id', '=', r.id).where('kind', '=', 'HOSTED').orderBy('created_at').execute()).map((a) => ({
            attempt_id: a.attempt_id, outcome: a.outcome, dispatch_attempt_id: a.dispatch_attempt_id, at: new Date(a.created_at).toISOString(),
          })),
          output: (await sql<{ len: number; output_sha256: string }>`select length(output)::int as len, output_sha256 from model_outputs where request_id = ${r.id}`.execute(trx)).rows.map((o) => ({ stored: true, length: o.len, sha256: o.output_sha256 }))[0] ?? { stored: false },
          draft_check: (await trx.selectFrom('draft_checks').select(['output_length', 'length_ok', 'phrase_matches', 'phrase_list_version', 'template_version', 'failing']).where('request_id', '=', r.id).executeTakeFirst()) ?? null,
          late_result: (await trx.selectFrom('late_results').select(['received_at', 'summary']).where('request_id', '=', r.id).executeTakeFirst()) ?? null,
          limitation: 'At most one application-initiated dispatch is made per request. The System does not control provider-side execution, and a recorded release does not prove the client received the output.',
        };
  const approverNames = approval
    ? await trx.selectFrom('accounts').select('display_name').where('id', '=', approval.approver_account_id).executeTakeFirst()
    : undefined;
  const dec = (d: (typeof decisions)[number]) => ({
    kind: d.kind, decision: d.decision, primary_reason_code: d.primary_code, findings: d.findings, applicable_rule_set: d.applicable_rule_set,
    policy_version: d.policy_version, decided_by: d.decided_by, at: new Date(d.created_at).toISOString(),
  });
  const initial = decisions.find((d) => d.kind === 'INITIAL');

  const bundle = {
    schema_version: BUNDLE_VERSION,
    label: BUNDLE_LABEL,
    generated_at: new Date().toISOString(),
    generated_by: { display_name: actor.displayName, roles: actor.roles },
    request: {
      id: r.id, status: r.status, primary_reason_code: r.primary_reason_code, action_type: r.action_type, action_class: r.action_class,
      operation: r.operation, resource: { type: r.resource_type, id: r.resource_id, name: tool?.name ?? dataset?.name ?? null },
      agent: agent ? { name: agent.name, version: agent.version } : null, requester: requester?.display_name ?? null,
      created_at: new Date(r.created_at).toISOString(), correlation_id: r.correlation_id, environment_generation: r.environment_generation,
      // Redaction (R19.4): known PUBLIC or INTERNAL parameters show their value, anything else only its classification.
      parameters: Object.entries(material.params ?? {}).map(([field, value]) => {
        const cls = known?.[field];
        return cls ? { field, value, classification: cls } : { field, classification: 'NOT_DISPLAYABLE' };
      }),
    },
    digest: { request_digest: Buffer.from(r.request_digest).toString('hex'), digest_key_id: r.digest_key_id, note: DIGEST_NOTE },
    policy_version: initial?.policy_version ?? null,
    initial_decision: initial ? dec(initial) : null,
    re_evaluation_records: decisions.filter((d) => d.kind !== 'INITIAL').map(dec),
    approval: task
      ? {
          task: { id: task.id, required_role: task.required_role, status: task.status, expires_at: new Date(task.expires_at).toISOString(), invalidation_reason: task.invalidation_reason, decided_at: task.decided_at ? new Date(task.decided_at).toISOString() : null },
          approval: approval
            ? {
                id: approval.id, status: approval.status, approver: approverNames?.display_name ?? null, approver_role: approval.approver_role,
                policy_version: approval.policy_version, applicable_rule_set: approval.applicable_rule_set, comment_recorded: approval.has_comment,
                expires_at: new Date(approval.expires_at).toISOString(), consumed_at: approval.consumed_at ? new Date(approval.consumed_at).toISOString() : null,
                invalidation_reason: approval.invalidation_reason,
              }
            : null,
        }
      : null,
    tool_calls: events.filter((e) => e.action === 'TOOL_CALL').map((e) => ({ event_id: e.event_id, at: new Date(e.ts).toISOString(), details: e.payload_summary })),
    data_access: events.filter((e) => e.action === 'DATA_ACCESS').map((e) => ({ event_id: e.event_id, at: new Date(e.ts).toISOString(), details: e.payload_summary })),
    hosted_operation: hosted,
    outcome: {
      state: outcomeState(r.status, !!receipt, r.action_class),
      status: r.status,
      receipt: receipt
        ? { outcome_reference: receipt.outcome_reference, operation_type: receipt.operation_type, completed_at: new Date(receipt.completed_at).toISOString(), completion_status: receipt.completion_status, target_ref: receipt.target_ref }
        : null,
    },
    audit_events: events.map((e) => ({
      seq: e.seq, event_id: e.event_id, at: new Date(e.ts).toISOString(), actor: `${e.actor_type.toLowerCase()}:${e.actor_id}`, action: e.action,
      decision: e.decision, reason_code: e.reason_code, policy_version: e.policy_version, findings: e.findings ?? undefined, details: e.payload_summary,
    })),
  };
  return redactSecrets(bundle) as Record<string, unknown>;
}

export type ExportResult = { httpStatus: number; body: unknown };

/** Builds the bundle and records the export as an Audit Event in the same transaction. No audit record, no bundle (R19.5). */
export async function exportEvidence(db: Db, requestId: string, actor: ExportActor): Promise<ExportResult> {
  return withExecutionTx(db, 'export', async (trx) => {
    // An export writes an audit event, so MAINTENANCE refuses it; it works again after maintenance ends (S6 amendment 5).
    if (!(await admittedNow(trx, 'EVIDENCE_EXPORT'))) return { httpStatus: 503, body: { error: 'ENVIRONMENT_RESET_IN_PROGRESS', explanation: explain('ENVIRONMENT_RESET_IN_PROGRESS') } };
    const bundle = await buildEvidenceBundle(trx, requestId, actor);
    if (!bundle) return { httpStatus: 404, body: { error: 'not_found' } };
    const req = bundle.request as { correlation_id: string };
    await insertAudit(trx, {
      actorId: actor.id, actorType: 'USER', action: 'EVIDENCE_EXPORTED', resourceType: 'ACTION_REQUEST', resourceId: requestId, requestId,
      correlationId: req.correlation_id, payload: { schema_version: BUNDLE_VERSION, audit_event_count: (bundle.audit_events as unknown[]).length },
    });
    return { httpStatus: 200, body: bundle };
  });
}
