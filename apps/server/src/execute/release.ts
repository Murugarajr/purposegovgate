import { admission } from '@pgg/core';
import {
  classifyRelease,
  evaluate as defaultEvaluate,
  explain,
  isRuleScopeReadable,
  uuidv7,
  type EvalResult,
  type Finding,
  type MaterialParams,
  type ReasonCode,
} from '@pgg/core';
import { credentialNoLongerValid, integrationStillAuthenticates, resolveRequesterRef, type IntegrationIdentity } from '../auth/auth';
import { AuditWriteError, bestEffortAudit, insertAudit } from '../audit/audit';
import type { AppConfig } from '../config/env';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import { withExecutionTx, type Trx } from '../db/tx';
import type { BusinessResult, ResponseOnly } from '../intake/intake';
import { loadRegistrySnapshot } from '../intake/snapshot';
import { describeRequest, statusBody } from '../intake/status';
import { serverNow, type Clock } from '../time';
import { RecheckFailure, evalRequestOf } from './receipt';
// T_release (design 3.7, tasks 18.2 and 18.3). The same procedure serves the original call and EVERY Output Release Request. It reads only the
// stored result. This module has no import path to the model adapter (a lint rule enforces it, R32.14), so retrieval cannot invoke, dispatch or
// redispatch a provider. There is no retrieval counter, and the output leaves this function only in the value returned AFTER the transaction
// committed (R32.16): the caller of `withExecutionTx` receives it once COMMIT has been acknowledged, never before.
export type ReleaseCaller =
  | { kind: 'AGENT'; integration: IntegrationIdentity; requesterRef: string | null }
  | { kind: 'REQUESTER'; accountId: string };
export interface ReleaseDeps {
  db: Db;
  config: AppConfig;
  evaluate?: typeof defaultEvaluate;
  clock?: Clock;
}
export interface ReleasedOutput {
  text: string;
  sha256: string;
}
export type ReleaseResult = (BusinessResult & { output?: ReleasedOutput; reviewNeeded?: Finding }) | ResponseOnly;
type Decision = 'RELEASED' | 'WITHHELD' | 'NOT_AVAILABLE';
const transient = (code: string, explanation = 'The release attempt could not be completed right now. Nothing was released and the request is unchanged. Try again.'): ResponseOnly => ({
  kind: 'response-only', httpStatus: 503, code, retryAfter: 1, body: { error: code, explanation },
});
/** A rejection that created no persisted state. It still carries a best-effort Audit Event, so every attempt that reaches the server leaves evidence (R15.13). */
const reject = (caller: ReleaseCaller, requestId: string, httpStatus: number, code: string, extra: Record<string, unknown> = {}): ResponseOnly => ({
  kind: 'response-only', httpStatus, code, body: { error: code, ...extra },
  audit: {
    actorId: caller.kind === 'AGENT' ? caller.integration.agentId : caller.accountId, actorType: caller.kind === 'AGENT' ? 'AGENT' : 'USER',
    action: 'OUTPUT_RELEASE_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: requestId, reasonCode: code, payload: { via: caller.kind === 'AGENT' ? 'GATEWAY' : 'REQUESTER_UI' },
  },
});
/** The evidence of every attempt that reaches the server must be written, or no output is returned (R32.16). */
async function releaseTx(deps: ReleaseDeps, trx: Trx, input: { caller: ReleaseCaller; requestId: string; attemptId: string }): Promise<ReleaseResult> {
  const { caller, requestId, attemptId } = input;
  const evaluate = deps.evaluate ?? defaultEvaluate;
  if (caller.kind === 'AGENT' && !(await integrationStillAuthenticates(trx, caller.integration))) {
    return credentialNoLongerValid(caller.integration.id, '/actions/:id/release'); // generic 401: nothing about retirement is disclosed (D3)
  }
  const sys = await trx.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
  if (!sys) throw new Error('the environment is not seeded');
  const generation = sys.environment_generation;
  if (!admission(sys.mode, 'OUTPUT_RELEASE').admitted) {
    return reject(caller, requestId, 503, 'ENVIRONMENT_RESET_IN_PROGRESS', { explanation: explain('ENVIRONMENT_RESET_IN_PROGRESS') });
  }
  const now = await serverNow(trx, deps.clock);
  let accountId: string;
  if (caller.kind === 'AGENT') {
    const ref = await resolveRequesterRef(trx, caller.requesterRef, caller.integration.id, generation);
    if (!ref.ok) {
      if (ref.reason === 'GENERATION_MISMATCH') return reject(caller, requestId, 409, 'ENVIRONMENT_GENERATION_MISMATCH', { explanation: explain('ENVIRONMENT_GENERATION_MISMATCH') });
      return reject(caller, requestId, 401, 'requester_session_invalid');
    }
    accountId = ref.accountId;
  } else {
    accountId = caller.accountId;
  }
  // L2: the request row, waiting (bounded by the lock timeout). The caller's own scope is part of the lookup, so a stranger cannot even tell it exists.
  let q = trx.selectFrom('action_requests').selectAll().where('id', '=', requestId).where('requester_account_id', '=', accountId);
  if (caller.kind === 'AGENT') q = q.where('integration_id', '=', caller.integration.id);
  const request = await q.forUpdate().executeTakeFirst();
  if (!request) return reject(caller, requestId, 404, 'not_found');
  if (request.environment_generation !== generation) return reject(caller, requestId, 409, 'ENVIRONMENT_GENERATION_MISMATCH', { explanation: explain('ENVIRONMENT_GENERATION_MISMATCH') });
  const via = caller.kind === 'AGENT' ? 'GATEWAY' : 'REQUESTER_UI';
  const common = { requestId: request.id, correlationId: request.correlation_id, generation };
  const stored = await trx.selectFrom('model_outputs').select(['output', 'output_sha256']).where('request_id', '=', request.id).executeTakeFirst();
  const evidence = async (decision: Decision, code: ReasonCode | null, extra: Record<string, unknown> = {}) =>
    insertAudit(trx, {
      ...common, actorId: caller.kind === 'AGENT' ? caller.integration.agentId : accountId, actorType: caller.kind === 'AGENT' ? 'AGENT' : 'USER',
      action: 'OUTPUT_RELEASE_ATTEMPT', resourceType: 'ACTION_REQUEST', resourceId: request.id, decision: decision === 'RELEASED' ? 'ALLOW' : 'DENY', reasonCode: code,
      // The attempt ID, the decision and the digest. Never the output, and never a claim that the client received it (R32.17): "output returned in response".
      payload: { release_attempt_id: attemptId, decision, via, status_before: request.status, output_sha256: stored?.output_sha256 ?? null, ...extra },
    });
  // Status gate (R32.15): only RESULT_RECORDED or EXECUTED with a stored output can release. Everything else gets status and no output.
  if (request.action_class !== 'HOSTED' || !['RESULT_RECORDED', 'EXECUTED'].includes(request.status) || !stored) {
    await evidence('NOT_AVAILABLE', null);
    const d = await describeRequest(trx as unknown as Db, request.id);
    return { kind: 'business', httpStatus: 200, body: { ...statusBody(d!, true, { timeoutMs: deps.config.modelTimeoutMs, now }), release: 'NOT_AVAILABLE' } };
  }
  // Fresh recheck (R33.4): the same stored request, against CURRENT state, recorded as a Re-evaluation Record.
  const material = request.material_params as MaterialParams;
  const evalReq = evalRequestOf(material);
  const integ = await trx.selectFrom('integrations').select('status').where('id', '=', request.integration_id).executeTakeFirst();
  const { snapshot } = await loadRegistrySnapshot(trx, { integrationId: request.integration_id, req: evalReq });
  let ev: EvalResult;
  try {
    ev = evaluate(evalReq, snapshot, now);
  } catch {
    throw new RecheckFailure(); // a Policy Engine failure is infrastructure: the attempt rolls back and nothing is withheld (R32.19)
  }
  const findings: Finding[] = [...ev.findings];
  if (snapshot.tool && (snapshot.tool.version !== material.resourceVersion || snapshot.tool.status !== 'ACTIVE')) {
    findings.push({ findingId: 'RESOURCE_VERSION#0', checkId: 'RESOURCE_VERSION', code: 'RESOURCE_VERSION_CHANGED', detail: {} });
  }
  // The originating integration's own lifecycle is read directly: it does not depend on deriving the Agent (D3).
  const cls = classifyRelease({ integrationRetired: integ?.status === 'RETIRED', findings, scopeReadable: isRuleScopeReadable(request.scope_values) });
  const first = request.status === 'RESULT_RECORDED';
  await trx.insertInto('decisions').values({
    id: uuidv7(), request_id: request.id, kind: 'REEVAL_RELEASE',
    decision: cls.kind === 'PASS' ? 'ALLOW' : cls.kind === 'CONFIRMED_DENIAL' ? 'DENY' : 'UNKNOWN_OR_INCOMPLETE',
    primary_code: cls.kind === 'CONFIRMED_DENIAL' ? cls.primary : cls.kind === 'UNDETERMINED' ? 'POLICY_APPLICABILITY_UNKNOWN' : null,
    findings: JSON.stringify(cls.kind === 'CONFIRMED_DENIAL' ? [...cls.findings, ...findings.filter((f) => !cls.findings.includes(f))] : cls.kind === 'UNDETERMINED' ? [cls.finding, ...findings] : findings),
    applicable_rule_set: JSON.stringify(ev.applicableRuleSet), rule_scope_values: JSON.stringify(ev.scopeValues), policy_version: ev.policyVersion,
    decided_by: 'POLICY_ENGINE', created_at: now,
  }).execute();
  const base = { request_id: request.id, policy_version: ev.policyVersion };
  const describe = async () => statusBody((await describeRequest(trx as unknown as Db, request.id))!, true, { timeoutMs: deps.config.modelTimeoutMs, now });
  if (cls.kind === 'PASS') {
    if (first) {
      const u = await trx.updateTable('action_requests').set({ status: 'EXECUTED', previous_status: 'RESULT_RECORDED', primary_reason_code: null }).where('id', '=', request.id).where('status', '=', 'RESULT_RECORDED').executeTakeFirst();
      if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked'); // cannot happen under the row lock; fail closed
    }
    const ev1 = await evidence('RELEASED', null, { first_release: first });
    if (first) {
      await insertAudit(trx, { ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'HOSTED_RELEASED', resourceType: 'ACTION_REQUEST', resourceId: request.id, decision: 'ALLOW', policyVersion: ev.policyVersion, payload: { outcome: 'EXECUTED', operation: 'HOSTED_MODEL', output_sha256: stored.output_sha256 } });
    }
    return {
      kind: 'business', httpStatus: 200,
      body: { ...base, decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, explanation: 'Output returned in this response. The same stored output can be requested again; the model is not called again.', release: 'RELEASED', audit_event_id: ev1.eventId, hosted_state: 'released', replay: !first },
      output: { text: stored.output, sha256: stored.output_sha256 },
    };
  }
  if (cls.kind === 'CONFIRMED_DENIAL') {
    if (first) {
      const u = await trx.updateTable('action_requests').set({ status: 'OUTPUT_WITHHELD', previous_status: 'RESULT_RECORDED', primary_reason_code: cls.primary }).where('id', '=', request.id).where('status', '=', 'RESULT_RECORDED').executeTakeFirst();
      if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked');
    }
    const ev1 = await evidence('WITHHELD', cls.primary, { first_release: first, permanent: first });
    const d = await describe();
    return { kind: 'business', httpStatus: 200, body: { ...d, ...base, release: 'WITHHELD', primary_reason_code: cls.primary, explanation: first ? `${explain(cls.primary)} The output is permanently withheld.` : `${explain(cls.primary)} The output is withheld for this attempt only.`, audit_event_id: ev1.eventId } };
  }
  if (cls.kind !== 'UNDETERMINED') throw new Error('unexpected release classification'); // INFRASTRUCTURE is never produced from findings
  // UNDETERMINED: this attempt only. The status is unchanged (a RESULT_RECORDED result stays pending release) and nothing is released.
  const ev1 = await evidence('WITHHELD', 'POLICY_APPLICABILITY_UNKNOWN', { first_release: first, permanent: false });
  const d = await describe();
  return { kind: 'business', httpStatus: 200, body: { ...d, ...base, release: 'WITHHELD', primary_reason_code: 'POLICY_APPLICABILITY_UNKNOWN', explanation: `${explain('POLICY_APPLICABILITY_UNKNOWN')} Nothing was released for this attempt.`, audit_event_id: ev1.eventId }, reviewNeeded: cls.finding };
}
/** Maps a failed attempt. Every failure is infrastructure: the transaction rolled back, the status is unchanged, and nothing is withheld (R32.19). */
function releaseFailure(err: unknown): ResponseOnly {
  if (err instanceof AuditWriteError) return transient('AUDIT_WRITE_FAILED', explain('AUDIT_WRITE_FAILED'));
  if (err instanceof RecheckFailure) return transient('POLICY_EVALUATION_FAILED', explain('POLICY_EVALUATION_FAILED'));
  const f = classifyDbError(err);
  switch (f.kind) {
    case 'LOCK_TIMEOUT': return transient('busy');
    case 'DEADLOCK':
    case 'SERIALIZATION':
    case 'STATEMENT_TIMEOUT':
    case 'POOL_TIMEOUT':
      return transient('transient_failure');
    case 'CONNECTION_LOST':
      // The COMMIT may or may not have happened. No output is returned either way; a later release returns it if the first one committed (R32.16).
      return { kind: 'response-only', httpStatus: 504, code: 'outcome_unconfirmed', body: { error: 'outcome_unconfirmed', explanation: 'The release outcome could not be confirmed and no output was returned. Request the release again.' } };
    default:
      throw err;
  }
}
/** One release attempt (original call or Output Release Request). The output, if any, is in the result only after the commit succeeded. */
export async function runRelease(deps: ReleaseDeps, input: { caller: ReleaseCaller; requestId: string }): Promise<ReleaseResult> {
  const attemptId = uuidv7();
  let result: ReleaseResult;
  try {
    result = await withExecutionTx(deps.db, 'release', (trx) => releaseTx(deps, trx, { ...input, attemptId }));
  } catch (err) {
    return releaseFailure(err);
  }
  if (result.kind === 'business' && result.reviewNeeded) {
    // Routed for review in a SEPARATE best-effort transaction, when the audit store is writable (R33.4). It never blocks or alters the response.
    await bestEffortAudit(deps.db, {
      actorId: 'policy-engine', actorType: 'SYSTEM', action: 'OUTPUT_RELEASE_REVIEW_NEEDED', resourceType: 'ACTION_REQUEST', resourceId: input.requestId, requestId: input.requestId,
      reasonCode: 'POLICY_APPLICABILITY_UNKNOWN', findings: [result.reviewNeeded], payload: { release_attempt_id: attemptId, route_to: ['SECURITY_OWNER', 'Administrator'] },
    });
  }
  return result;
}
