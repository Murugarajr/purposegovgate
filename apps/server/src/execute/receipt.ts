import {
  RELEASE_RECHECK_DENIAL_CODES,
  evaluate as defaultEvaluate,
  explain,
  uuidv7,
  type EvalRequest,
  type EvalResult,
  type MaterialParams,
} from '@pgg/core';
import { sql } from 'kysely';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import { loadRegistrySnapshot } from '../intake/snapshot';

/** The policy engine threw while rechecking. The caller rolls back and reports a transient failure (R32.19 pattern). */
export class RecheckFailure extends Error {
  constructor() {
    super('policy evaluation failed during the receipt recheck');
    this.name = 'RecheckFailure';
  }
}

export const evalRequestOf = (m: MaterialParams): EvalRequest => ({
  agentVersion: m.agentVersion,
  actionType: m.actionType as EvalRequest['actionType'],
  resourceType: m.actionType === 'DATA_ACCESS' ? 'DATASET' : 'TOOL',
  resourceId: m.resource,
  resourceVersion: m.resourceVersion,
  operation: m.operation,
  requestedFields: m.fields,
  declaredPurpose: m.declaredPurpose,
  environment: m.environment,
});

export interface Receipt {
  request_id: string;
  outcome_reference: string;
  operation_type: string;
  completed_at: string;
  completion_status: string;
  target_ref?: string;
}

interface RequestFacts {
  id: string;
  integration_id: string;
  correlation_id: string;
  environment_generation: string;
  material_params: MaterialParams;
}

/**
 * The response for a matching retry or an /execute retry of an EXECUTED Local Governed Write (R14.5, R34.7, R34.22).
 *
 * It rechecks the caller's authorization under the R33.4 conditions against CURRENT state, records that check as a
 * Re-evaluation Record with its Audit Event, and returns the stored, minimal Operation Receipt only if the check passed AND the
 * record was durably written. Otherwise it returns status metadata only. It never repeats the effect and never writes
 * Execution Evidence. The check and its record are skipped for no one: if the record cannot be written, no receipt is returned.
 *
 * The write of the record runs inside a savepoint so that a failed audit insert cannot abort the caller's transaction, and the
 * response still truthfully says the request completed.
 */
export async function executedWriteRetryBody(
  trx: Trx,
  args: { request: RequestFacts; evaluate?: typeof defaultEvaluate; actorId: string; now: Date; via: 'matching-retry' | 'execute' },
): Promise<Record<string, unknown>> {
  const { request } = args;
  const evaluate = args.evaluate ?? defaultEvaluate;
  const evalReq = evalRequestOf(request.material_params);
  const { snapshot } = await loadRegistrySnapshot(trx, { integrationId: request.integration_id, req: evalReq });
  let ev: EvalResult;
  try {
    ev = evaluate(evalReq, snapshot, args.now);
  } catch {
    throw new RecheckFailure();
  }
  const denial = ev.findings.filter((f) => RELEASE_RECHECK_DENIAL_CODES.includes(f.code));
  const authorized = denial.length === 0;

  const outcome = await trx.selectFrom('operation_receipts').selectAll().where('request_id', '=', request.id).executeTakeFirst();
  const base: Record<string, unknown> = {
    request_id: request.id,
    decision: 'ALLOW',
    status: 'EXECUTED',
    primary_reason_code: 'ACTION_ALREADY_EXECUTED',
    explanation: explain('ACTION_ALREADY_EXECUTED'),
    policy_version: ev.policyVersion,
    outcome_reference: outcome?.outcome_reference ?? null,
    replay: true,
  };

  let recorded = false;
  await sql`savepoint receipt_recheck`.execute(trx);
  try {
    await trx
      .insertInto('decisions')
      .values({
        id: uuidv7(), request_id: request.id, kind: 'REEVAL_RELEASE', decision: authorized ? 'ALLOW' : 'DENY',
        primary_code: authorized ? null : denial[0]!.code, findings: JSON.stringify(ev.findings),
        applicable_rule_set: JSON.stringify(ev.applicableRuleSet), rule_scope_values: JSON.stringify(ev.scopeValues),
        policy_version: ev.policyVersion, decided_by: 'POLICY_ENGINE', created_at: args.now,
      })
      .execute();
    await insertAudit(trx, {
      actorId: args.actorId, actorType: 'AGENT', action: authorized ? 'RECEIPT_RETURNED' : 'RECEIPT_WITHHELD', resourceType: 'ACTION_REQUEST',
      resourceId: request.id, requestId: request.id, correlationId: request.correlation_id, generation: request.environment_generation,
      decision: authorized ? 'ALLOW' : 'DENY', policyVersion: ev.policyVersion, findings: authorized ? undefined : denial,
      payload: { via: args.via, receipt_returned: authorized },
    });
    await sql`release savepoint receipt_recheck`.execute(trx);
    recorded = true;
  } catch {
    await sql`rollback to savepoint receipt_recheck`.execute(trx);
  }

  if (authorized && recorded && outcome) {
    const receipt: Receipt = {
      request_id: outcome.request_id,
      outcome_reference: outcome.outcome_reference,
      operation_type: outcome.operation_type,
      completed_at: new Date(outcome.completed_at).toISOString(),
      completion_status: outcome.completion_status,
      ...(outcome.target_ref ? { target_ref: outcome.target_ref } : {}),
    };
    return { ...base, receipt };
  }
  return base;
}
