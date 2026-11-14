import { explain, type Decision, type ReasonCode } from '@pgg/core';
import { sql } from 'kysely';
import { credentialNoLongerValid, integrationStillAuthenticates, resolveRequesterRef, type IntegrationIdentity } from '../auth/auth';
import type { AuditInput } from '../audit/audit';
import type { Db } from '../db/pool';

export interface RequestDescription {
  requestId: string;
  status: string;
  primaryReasonCode: ReasonCode | null;
  decision: Decision | null;
  policyVersion: string | null;
  auditEventId: string | null;
  outcomeReference: string | null;
  actionType: string;
  actionClass: string;
  resourceName: string | null;
  createdAt: Date;
  requesterAccountId: string | null;
}

/** Reads the committed state of one request. Works on a pool or inside a transaction. */
export async function describeRequest(q: Db, requestId: string): Promise<RequestDescription | null> {
  const r = await sql<{
    id: string;
    status: string;
    primary_reason_code: string | null;
    action_type: string;
    action_class: string;
    created_at: Date;
    requester_account_id: string | null;
    decision: string | null;
    policy_version: string | null;
    resource_name: string | null;
    evaluated_event: string | null;
    outcome_event: string | null;
  }>`
    select r.id, r.status, r.primary_reason_code, r.action_type, r.action_class, r.created_at, r.requester_account_id,
           d.decision, d.policy_version,
           coalesce((select name from datasets where id = r.resource_id), (select name from tools where id = r.resource_id)) as resource_name,
           (select event_id::text from audit_events where request_id = r.id and action = 'POLICY_EVALUATED' order by seq limit 1) as evaluated_event,
           (select event_id::text from audit_events where request_id = r.id and action = 'EXECUTION_COMMITTED' order by seq limit 1) as outcome_event
    from action_requests r left join decisions d on d.request_id = r.id and d.kind = 'INITIAL'
    where r.id = ${requestId}
  `.execute(q);
  const row = r.rows[0];
  if (!row) return null;
  return {
    requestId: row.id,
    status: row.status,
    primaryReasonCode: row.primary_reason_code as ReasonCode | null,
    decision: row.decision as Decision | null,
    policyVersion: row.policy_version,
    auditEventId: row.evaluated_event,
    outcomeReference: row.outcome_event,
    actionType: row.action_type,
    actionClass: row.action_class,
    resourceName: row.resource_name,
    createdAt: row.created_at,
    requesterAccountId: row.requester_account_id,
  };
}

/**
 * The agent-facing view of a request that already exists. It carries status metadata only: never dataset records, model
 * output or receipt bodies (R14.8, R34.8, R34.16), and lifecycle codes stay generic (R11.12).
 */
export function statusBody(d: RequestDescription, replay: boolean): Record<string, unknown> {
  const completed = d.status === 'EXECUTED';
  const write = d.actionClass === 'LOCAL_WRITE';
  let explanation: string;
  if (completed) {
    explanation = write
      ? 'Allowed and completed. The redacted receipt is returned only on an authenticated matching retry, never by a status lookup.'
      : 'Allowed under configured policy. The completed result is not delivered again; submit a new governed request to read it again.';
  } else if (d.status === 'AWAITING_APPROVAL') {
    explanation = explain('HUMAN_APPROVAL_REQUIRED');
  } else if (d.status === 'AUTHORIZED') {
    explanation = 'Approved by the accountable owner. It runs only when the agent calls execute.';
  } else {
    explanation = explain(d.primaryReasonCode, { resourceName: d.resourceName ?? undefined }, 'agent');
  }
  return {
    request_id: d.requestId,
    decision: d.decision,
    status: d.status,
    primary_reason_code: d.primaryReasonCode,
    explanation,
    policy_version: d.policyVersion,
    audit_event_id: d.auditEventId,
    outcome_reference: d.outcomeReference,
    replay,
  };
}

export interface StatusLookupResult {
  httpStatus: number;
  body: Record<string, unknown>;
  /** Present only when the credential stopped authenticating during the lookup (R9.5). Written best-effort by the route. */
  audit?: AuditInput;
}

const NOT_FOUND: StatusLookupResult = { httpStatus: 404, body: { error: 'not_found' } };

/**
 * Status lookup by request ID or scoped Idempotency Key (R34.14 to R34.16). It resolves only inside the caller's own
 * Idempotency Scope (current generation, authenticated integration, authenticated requester). A key or id from another
 * scope returns the same not-found response as one that does not exist. Possession of a key is never authorization.
 */
export async function lookupStatus(
  db: Db,
  args: {
    integration: IntegrationIdentity;
    requesterRef: string | null;
    by: { kind: 'id'; id: string } | { kind: 'key'; key: string };
  },
): Promise<StatusLookupResult> {
  const sys = await db.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
  if (!sys) return { httpStatus: 503, body: { error: 'not_seeded' } };
  const ref = await resolveRequesterRef(db, args.requesterRef, args.integration.id, sys.environment_generation);
  if (!ref.ok) {
    if (ref.reason === 'GENERATION_MISMATCH') {
      return { httpStatus: 409, body: { error: 'ENVIRONMENT_GENERATION_MISMATCH', explanation: explain('ENVIRONMENT_GENERATION_MISMATCH') } };
    }
    return { httpStatus: 401, body: { error: 'requester_session_invalid' } };
  }

  let requestId: string | undefined;
  if (args.by.kind === 'key') {
    const m = await sql<{ request_id: string }>`
      select request_id from idempotency_mappings
      where environment_generation = ${sys.environment_generation} and integration_id = ${args.integration.id}
        and requester_account_id = ${ref.accountId} and idempotency_key = ${args.by.key}
    `.execute(db);
    requestId = m.rows[0]?.request_id;
  } else {
    const m = await sql<{ id: string }>`
      select id from action_requests
      where id = ${args.by.id} and environment_generation = ${sys.environment_generation}
        and integration_id = ${args.integration.id} and requester_account_id = ${ref.accountId}
    `.execute(db);
    requestId = m.rows[0]?.id;
  }
  if (!requestId) return NOT_FOUND;
  const d = await describeRequest(db, requestId);
  // Re-verify the credential AFTER the reads and immediately before answering: a retirement or revocation committed before this point
  // means nothing is returned through that integration (a status read takes no governance lock, so this is its only check).
  if (!(await integrationStillAuthenticates(db, args.integration))) {
    const { httpStatus, body, audit } = credentialNoLongerValid(args.integration.id, args.by.kind === 'id' ? '/actions/:id/status' : '/actions/by-key/:key/status');
    return { httpStatus, body, audit };
  }
  return d ? { httpStatus: 200, body: statusBody(d, false) } : NOT_FOUND;
}
