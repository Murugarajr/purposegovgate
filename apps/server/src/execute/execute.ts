import { admission } from '@pgg/core';
import {
  EXECUTION_PRECEDENCE,
  canonicalMaterialParams,
  digestsEqual,
  evaluate as defaultEvaluate,
  explain,
  requestDigest,
  selectPrimary,
  uuidv7,
  type EvalResult,
  type Finding,
  type MaterialParams,
  type ReasonCode,
} from '@pgg/core';
import { sql } from 'kysely';
import { isCurrentOwner } from '../approvals/approvals';
import { credentialNoLongerValid, integrationStillAuthenticates, resolveRequesterRef, type IntegrationIdentity } from '../auth/auth';
import { AuditWriteError, insertAudit, type AuditInput } from '../audit/audit';
import type { AppConfig } from '../config/env';
import { classifyDbError, DeterministicOperationError, NotImplementedInSliceError, UnsupportedOperationError } from '../db/errors';
import type { Db } from '../db/pool';
import { commitAttemptCommitted, confirmCommit, usageStartRecorded } from '../db/reconcile';
import { isCommitPhaseError, withExecutionTx, type Trx } from '../db/tx';
import type { BusinessResult, ResponseOnly } from '../intake/intake';
import { applyLocalWrite, localWriteFor } from '../intake/local-writes';
import { modelOf } from '../intake/intake';
import { resolveToolOperation, type ModelAdapter } from '../model';
import { draftMessagesOf, insertReservation, runHostedCall, type DispatchTicket } from './hosted';
import { loadRegistrySnapshot } from '../intake/snapshot';
import { describeRequest, statusBody } from '../intake/status';
import { serverNow, type Clock } from '../time';
import { RecheckFailure, evalRequestOf, executedWriteRetryBody, type Receipt } from './receipt';
import { insertUsageStart } from './usage-start';

export interface ExecuteDeps {
  db: Db;
  config: AppConfig;
  /** Injectable so tests can simulate a Policy Engine failure. */
  evaluate?: typeof defaultEvaluate;
  /** Pause before the bounded re-check after an uncertain commit. Tests shorten it. */
  recheckMs?: number;
  /** Test seam: server time. Absent in production, where PostgreSQL's now() is used. */
  clock?: Clock;
  /** The model provider, chosen by server configuration. Absent means the deterministic default fake. */
  model?: ModelAdapter;
}
export interface ExecuteInput {
  integration: IntegrationIdentity;
  requesterRef: string | null;
  requestId: string;
  /** Optional. Only ever checked against the stored request. It is never authority by itself (R14.3, R14.4). */
  approvalId?: string;
}
export type ExecuteResult = BusinessResult | ResponseOnly;

class RevalidationFailure extends Error {
  constructor(readonly requestId: string, readonly findings: Finding[], readonly primary: ReasonCode, readonly policyVersion: string, readonly scope: EvalResult['scopeValues'] | null) {
    super(`revalidation failed: ${primary}`);
  }
}
interface Stage {
  current: 'l1' | 'l2' | 'body';
}

const finding = (checkId: string, code: ReasonCode, detail: Finding['detail'] = {}): Finding => ({ findingId: `${checkId}#0`, checkId, code, detail });

function refuse(input: ExecuteInput, generation: string | null, httpStatus: number, code: ReasonCode | string, extra: Record<string, unknown> = {}): ResponseOnly {
  return {
    kind: 'response-only',
    httpStatus,
    code,
    body: { error: code, explanation: explain(code as ReasonCode), ...extra },
    // R15.13: a rejected attempt that creates no persisted state is recorded only when the audit store is writable.
    audit: {
      actorId: input.integration.agentId, actorType: 'AGENT', action: 'EXECUTE_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: input.requestId,
      requestId: null, reasonCode: code as ReasonCode, generation, payload: { request_id: input.requestId },
    } satisfies AuditInput,
  };
}

const transient = (code: string, explanation = 'The attempt could not be completed right now. Nothing was executed and the request is unchanged. Retry.'): ResponseOnly => ({
  kind: 'response-only', httpStatus: 503, code, retryAfter: 1, body: { error: code, explanation },
});

/**
 * T_commit (design 3.4): shared L1, the request row under NOWAIT, eligibility in R33.3 order, full revalidation with a
 * Re-evaluation Record, the intent record, approval consumption, the local effect, EXECUTED with its evidence, the attempt row and
 * the minimal Operation Receipt, all in one transaction. A failure rolls back all of it. T_close then records the result of a
 * failed revalidation or a deterministic failure. A transient rollback leaves the request AUTHORIZED.
 */
export async function runExecute(deps: ExecuteDeps, input: ExecuteInput, depth = 0): Promise<ExecuteResult> {
  const attemptId = uuidv7();
  // T_start (S5 repair of D3): an authorized local attempt is recorded as STARTED, and priced, in its own short transaction BEFORE the commit point. If that cannot be done
  // durably the attempt does not run. The attempt ID is the start's identity and is carried through the commit point and T_close.
  const notStarted = await recordStart(deps, input, attemptId);
  if (notStarted) return notStarted;
  const stage: Stage = { current: 'l1' };
  let committed: ExecuteResult;
  try {
    committed = await withExecutionTx(deps.db, 'commit', (trx) => commitTx(deps, trx, input, attemptId, stage));
  } catch (err) {
    if (err instanceof RevalidationFailure) return close(deps, input, { kind: 'REVALIDATION', failure: err, requestId: err.requestId, attemptId });
    if (err instanceof DeterministicOperationError) return close(deps, input, { kind: 'DETERMINISTIC', requestId: input.requestId, attemptId });
    // An uncertain COMMIT lands here and is reconciled to status only; a reservation that turns out to have committed is never dispatched (D4).
    return mapError(deps, input, err, stage, attemptId, depth);
  }
  // Only here, with the reservation COMMIT acknowledged, may the one provider call be made (R32.2, D4).
  if (committed.kind === 'business' && committed.dispatch) {
    const r = await runHostedCall({ db: deps.db, config: deps.config, model: modelOf(deps), evaluate: deps.evaluate, clock: deps.clock, recheckMs: deps.recheckMs }, committed.dispatch);
    if (r.kind === 'response-only') return r;
    const { output, ...rest } = r;
    return { kind: 'business', httpStatus: 200, body: output ? { ...rest.body, output } : rest.body };
  }
  return committed;
}

/**
 * T_start (S5 repair of D3). Shared L1, then the request row under NOWAIT. Only an AUTHORIZED LOCAL_WRITE request that belongs to this integration and requester, in the current
 * generation, is an attempt that can begin: a replay, a status read, an approval wait, a terminal request and a hosted request (which starts in its reservation transaction)
 * record nothing and go on to the commit transaction, which answers them exactly as before. The start row and its price are written together, in this transaction.
 * Returns null to go on, or the response to give: if the start cannot be durably recorded, nothing is run (fail closed) and nothing is counted.
 */
async function recordStart(deps: ExecuteDeps, input: ExecuteInput, attemptId: string): Promise<ExecuteResult | null> {
  const stage: Stage = { current: 'l1' };
  try {
    await withExecutionTx(deps.db, 'start', async (trx) => {
      stage.current = 'body';
      if (!(await integrationStillAuthenticates(trx, input.integration))) return;
      const sys = await trx.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
      if (!sys || !admission(sys.mode, 'EXECUTION_START').admitted) return; // the commit transaction refuses and answers
      const ref = await resolveRequesterRef(trx, input.requesterRef, input.integration.id, sys.environment_generation);
      if (!ref.ok) return;
      stage.current = 'l2';
      const request = await trx
        .selectFrom('action_requests').select(['id', 'status', 'action_class', 'agent_id', 'environment_generation'])
        .where('id', '=', input.requestId).where('integration_id', '=', input.integration.id).where('requester_account_id', '=', ref.accountId)
        .forUpdate().noWait().executeTakeFirst();
      stage.current = 'body';
      if (!request || request.environment_generation !== sys.environment_generation || request.status !== 'AUTHORIZED' || request.action_class !== 'LOCAL_WRITE') return;
      await insertUsageStart(trx, { startId: attemptId, requestId: request.id, agentId: request.agent_id, kind: 'TOOL', startedAt: await serverNow(trx, deps.clock) });
    });
    return null;
  } catch (err) {
    const f = classifyDbError(err);
    if (f.kind === 'LOCK_TIMEOUT' && stage.current === 'l2') return { ...refuse(input, null, 409, 'ACTION_IN_PROGRESS'), retryAfter: 1, audit: undefined };
    if (f.kind === 'CONNECTION_LOST' || isCommitPhaseError(err)) {
      // The COMMIT may or may not have happened. If the start is durable the attempt proceeds (it has begun and is counted once); if it cannot be found it does not run.
      if ((await confirmCommit(usageStartRecorded(deps.db, attemptId), { recheckMs: deps.recheckMs })) === 'COMMITTED') return null;
    }
    return transient(
      f.kind === 'LOCK_TIMEOUT' ? 'governance_change_in_progress' : 'start_not_recorded',
      'The attempt could not be recorded as started, so it was not run. Nothing was executed and the request is unchanged. Retry.',
    );
  }
}

async function mapError(deps: ExecuteDeps, input: ExecuteInput, err: unknown, stage: Stage, attemptId: string, depth: number): Promise<ExecuteResult> {
  if (err instanceof AuditWriteError) return transient('AUDIT_WRITE_FAILED', explain('AUDIT_WRITE_FAILED')); // R16.5: nothing executed, still AUTHORIZED
  if (err instanceof RecheckFailure) return transient('POLICY_EVALUATION_FAILED', explain('POLICY_EVALUATION_FAILED'));
  if (err instanceof UnsupportedOperationError) {
    return { kind: 'response-only', httpStatus: 422, code: 'unsupported_operation', body: { error: 'unsupported_operation', explanation: 'This tool and operation combination is not supported. Nothing was reserved or executed.' } };
  }
  if (err instanceof NotImplementedInSliceError) {
    return { kind: 'response-only', httpStatus: 501, code: 'NOT_IMPLEMENTED_IN_SLICE', body: { error: 'NOT_IMPLEMENTED_IN_SLICE', explanation: `${err.feature} is not available yet; nothing was executed.` } };
  }
  const f = classifyDbError(err);
  switch (f.kind) {
    case 'LOCK_TIMEOUT':
      if (stage.current === 'l2') return { ...refuse(input, null, 409, 'ACTION_IN_PROGRESS'), retryAfter: 1, audit: undefined };
      return transient(stage.current === 'l1' ? 'governance_change_in_progress' : 'busy');
    case 'DEADLOCK':
    case 'SERIALIZATION':
    case 'STATEMENT_TIMEOUT':
    case 'POOL_TIMEOUT':
      return transient('transient_failure');
    case 'CONNECTION_LOST': {
      // The COMMIT may or may not have happened. Look the attempt up, never repeat the effect, never guess (R31.8).
      const outcome = await confirmCommit(commitAttemptCommitted(deps.db, attemptId), { recheckMs: deps.recheckMs });
      if (outcome === 'COMMITTED' && depth === 0) return runExecute(deps, input, depth + 1); // resolves through the already-executed path
      return {
        kind: 'response-only', httpStatus: 504, code: 'outcome_unconfirmed',
        body: { error: 'outcome_unconfirmed', explanation: 'The outcome could not be confirmed. Query the request status before any further attempt.' },
      };
    }
    default:
      throw err;
  }
}

async function commitTx(deps: ExecuteDeps, trx: Trx, input: ExecuteInput, attemptId: string, stage: Stage): Promise<ExecuteResult> {
  stage.current = 'body';
  const { config } = deps;
  const evaluate = deps.evaluate ?? defaultEvaluate;
  // Authenticated before L1; a retirement or credential revocation may have committed since. Re-verify first (R9.5), so nothing, including the
  // already-executed path that returns a stored receipt, is served through a retired integration.
  if (!(await integrationStillAuthenticates(trx, input.integration))) return credentialNoLongerValid(input.integration.id, '/actions/:id/execute');
  const sys = await trx.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
  if (!sys) throw new Error('the environment is not seeded');
  const generation = sys.environment_generation;
  if (!admission(sys.mode, 'EXECUTION_COMMIT').admitted) return refuse(input, generation, 503, 'ENVIRONMENT_RESET_IN_PROGRESS');
  const now = await serverNow(trx, deps.clock);

  const ref = await resolveRequesterRef(trx, input.requesterRef, input.integration.id, generation);
  if (!ref.ok) {
    if (ref.reason === 'GENERATION_MISMATCH') return refuse(input, generation, 409, 'ENVIRONMENT_GENERATION_MISMATCH');
    return { kind: 'response-only', httpStatus: 401, code: 'requester_session_invalid', body: { error: 'requester_session_invalid' } };
  }

  // L2: the request row, NOWAIT, scoped to the caller's integration and requester. Another attempt holding it means ACTION_IN_PROGRESS.
  stage.current = 'l2';
  const request = await trx
    .selectFrom('action_requests').selectAll()
    .where('id', '=', input.requestId).where('integration_id', '=', input.integration.id).where('requester_account_id', '=', ref.accountId)
    .forUpdate().noWait().executeTakeFirst();
  stage.current = 'body';
  if (!request) return { kind: 'response-only', httpStatus: 404, code: 'not_found', body: { error: 'not_found' } };
  if (request.environment_generation !== generation) return refuse(input, generation, 409, 'ENVIRONMENT_GENERATION_MISMATCH');

  const material = request.material_params as MaterialParams;
  const common = { requestId: request.id, correlationId: request.correlation_id, generation };
  const d = await describeRequest(trx as unknown as Db, request.id);
  if (!d) throw new Error('request vanished under its lock');
  const hostedCtx = { timeoutMs: deps.config.modelTimeoutMs, now };

  // ---- eligibility, in R33.3 order ----
  if (request.status === 'EXECUTED') {
    if (request.action_class === 'LOCAL_WRITE') {
      const body = await executedWriteRetryBody(trx, {
        request: { id: request.id, integration_id: request.integration_id, correlation_id: request.correlation_id, environment_generation: generation, material_params: material },
        evaluate: deps.evaluate, actorId: input.integration.agentId, now, via: 'execute',
      });
      return { kind: 'business', httpStatus: 200, body };
    }
    return { kind: 'business', httpStatus: 200, body: { ...statusBody(d, true, hostedCtx), primary_reason_code: 'ACTION_ALREADY_EXECUTED', explanation: explain('ACTION_ALREADY_EXECUTED') } };
  }
  if (['DENIED', 'FAILED', 'EXPIRED', 'INCOMPLETE', 'OUTCOME_UNKNOWN', 'OUTPUT_WITHHELD'].includes(request.status)) {
    return { kind: 'business', httpStatus: 200, body: statusBody(d, true, hostedCtx) };
  }
  if (input.approvalId) {
    const a = await trx.selectFrom('approvals').select(['id', 'request_id', 'status']).where('id', '=', input.approvalId).executeTakeFirst();
    if (a?.status === 'CONSUMED') return refuse(input, generation, 409, 'APPROVAL_ALREADY_USED', { status: request.status });
    if (!a || a.request_id !== request.id) return refuse(input, generation, 409, 'APPROVAL_REQUEST_MISMATCH', { status: request.status });
  }
  if (request.status === 'AWAITING_APPROVAL') return { kind: 'business', httpStatus: 200, body: { ...statusBody(d, true, hostedCtx), primary_reason_code: 'HUMAN_APPROVAL_REQUIRED', explanation: explain('HUMAN_APPROVAL_REQUIRED') } };
  if (request.status === 'BLOCKED_PENDING_REVIEW') {
    return { kind: 'business', httpStatus: 200, body: { ...statusBody(d, true, hostedCtx), primary_reason_code: 'POLICY_APPLICABILITY_UNKNOWN', explanation: explain('POLICY_APPLICABILITY_UNKNOWN') } };
  }
  if (request.status === 'DISPATCHED' || request.status === 'RESULT_RECORDED') {
    // A hosted request that is already dispatched or holds a stored result: status only, never a second dispatch and never output (R34.12, R32.14).
    const body = statusBody(d, true, hostedCtx);
    return { kind: 'business', httpStatus: 200, body: request.status === 'DISPATCHED' && body.hosted_state === 'in_flight' ? { ...body, primary_reason_code: 'ACTION_IN_PROGRESS' } : body };
  }
  if (request.status !== 'AUTHORIZED') throw new NotImplementedInSliceError('Execution of this request state');
  // Fail closed: a local attempt reaches revalidation and the commit point only with its durable start. (A request that became AUTHORIZED after T_start looked is asked to retry.)
  if (request.action_class === 'LOCAL_WRITE' && !(await trx.selectFrom('usage_starts').select('start_id').where('start_id', '=', attemptId).executeTakeFirst())) {
    return transient('start_not_recorded', 'The attempt was not recorded as started, so it was not run. Nothing was executed and the request is unchanged. Retry.');
  }

  // ---- revalidation (R13) ----
  const evalReq = evalRequestOf(material);
  const { snapshot } = await loadRegistrySnapshot(trx, { integrationId: request.integration_id, req: evalReq });
  let ev: EvalResult;
  try {
    ev = evaluate(evalReq, snapshot, now);
  } catch {
    throw new RecheckFailure();
  }
  const failing: Finding[] = ev.findings.filter((f) => f.code !== 'HUMAN_APPROVAL_REQUIRED'); // satisfied below, or it is added back
  const needsApproval = ev.findings.some((f) => f.code === 'HUMAN_APPROVAL_REQUIRED');
  if (snapshot.tool && (snapshot.tool.version !== material.resourceVersion || snapshot.tool.status !== 'ACTIVE')) {
    failing.push(finding('RESOURCE_VERSION', 'RESOURCE_VERSION_CHANGED'));
  }
  const recomputed = requestDigest(config.digestKey, canonicalMaterialParams(material));
  if (!digestsEqual(recomputed, Buffer.from(request.request_digest))) failing.push(finding('REQUEST_DIGEST', 'REQUEST_PARAMETERS_CHANGED'));

  const approval = await trx.selectFrom('approvals').selectAll().where('request_id', '=', request.id).executeTakeFirst();
  if (needsApproval || approval) {
    if (!approval) failing.push(finding('APPROVAL', 'HUMAN_APPROVAL_REQUIRED'));
    else {
      if (approval.status === 'CONSUMED') failing.push(finding('APPROVAL', 'APPROVAL_ALREADY_USED'));
      else if (approval.status === 'EXPIRED' || new Date(approval.expires_at).getTime() <= now.getTime()) failing.push(finding('APPROVAL', 'APPROVAL_EXPIRED'));
      else if (approval.status === 'INVALIDATED') {
        failing.push(finding('APPROVAL', approval.invalidation_reason === 'APPLICABLE_POLICY_CHANGE' ? 'APPROVAL_POLICY_CHANGED' : 'APPROVAL_INVALIDATED'));
      } else {
        if (!digestsEqual(Buffer.from(approval.request_digest), Buffer.from(request.request_digest))) failing.push(finding('APPROVAL_DIGEST', 'APPROVAL_REQUEST_MISMATCH'));
        const task = await trx.selectFrom('approval_tasks').select(['use_case_id']).where('id', '=', approval.task_id).executeTakeFirstOrThrow();
        if (!(await isCurrentOwner(trx, { useCaseId: task.use_case_id, role: approval.approver_role, accountId: approval.approver_account_id }))) {
          failing.push(finding('APPROVER_ROLE', 'APPROVAL_INVALIDATED', { reason: 'approver_no_longer_holds_role' }));
        }
        if (approval.approver_account_id === request.requester_account_id) failing.push(finding('APPROVER_SEPARATION', 'REQUESTER_CANNOT_APPROVE'));
      }
    }
  }
  if (failing.length > 0) {
    const primary = selectPrimary(failing.map((f) => f.code), EXECUTION_PRECEDENCE) ?? failing[0]!.code;
    throw new RevalidationFailure(request.id, failing, primary, ev.policyVersion, ev.scopeValues);
  }

  // ---- the commit point: everything below commits together or not at all ----
  await trx.insertInto('decisions').values({
    id: uuidv7(), request_id: request.id, kind: 'REEVAL_COMMIT', decision: 'ALLOW', primary_code: null, findings: JSON.stringify(ev.findings),
    applicable_rule_set: JSON.stringify(ev.applicableRuleSet), rule_scope_values: JSON.stringify(ev.scopeValues), policy_version: ev.policyVersion,
    decided_by: 'POLICY_ENGINE', created_at: now,
  }).execute();
  const toolName = snapshot.tool?.name ?? '';
  if (request.action_class === 'HOSTED') {
    // T_reserve (R32.2): everything above is the Revalidation. Intent, approval consumption and the reservation commit together, BEFORE anything is sent.
    const op = resolveToolOperation(toolName, material.operation);
    if (!op || op.actionClass !== 'HOSTED' || op.handler !== 'DRAFT_REPLY') throw new UnsupportedOperationError(toolName || null, material.operation);
    const messages = draftMessagesOf(material);
    await insertAudit(trx, {
      ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'EXECUTION_INTENT', resourceType: 'TOOL', resourceId: request.resource_id,
      decision: 'ALLOW', policyVersion: ev.policyVersion, payload: { operation: 'HOSTED_MODEL', tool: toolName, approval_id: approval?.id ?? null },
    });
    if (approval) {
      const consumed = await trx.updateTable('approvals').set({ status: 'CONSUMED', consumed_at: now }).where('id', '=', approval.id).where('status', '=', 'APPROVED').returning('id').execute();
      if (consumed.length !== 1) throw new RevalidationFailure(request.id, [finding('APPROVAL', 'APPROVAL_INVALIDATED')], 'APPROVAL_INVALIDATED', ev.policyVersion, ev.scopeValues); // R14.2
    }
    await trx.updateTable('action_requests').set({ status: 'DISPATCHED', previous_status: 'AUTHORIZED', primary_reason_code: null, dispatched_at: now }).where('id', '=', request.id).where('status', '=', 'AUTHORIZED').execute();
    await insertReservation(trx, { requestId: request.id, agentId: request.agent_id, dispatchAttemptId: attemptId, correlationId: request.correlation_id, generation, policyVersion: ev.policyVersion, toolName, timeoutMs: deps.config.modelTimeoutMs, now, actor: 'APPROVAL' });
    const ticket: DispatchTicket = {
      requestId: request.id, dispatchAttemptId: attemptId, correlationId: request.correlation_id, generation, policyVersion: ev.policyVersion,
      caller: { kind: 'AGENT', integration: input.integration, requesterRef: input.requesterRef }, messages,
    };
    return {
      kind: 'business', httpStatus: 200, dispatch: ticket,
      body: { request_id: request.id, decision: 'ALLOW', status: 'DISPATCHED', primary_reason_code: null, explanation: 'The model call was reserved and is being made once. Its outcome is recorded when it ends; it is never sent again.', policy_version: ev.policyVersion, hosted_state: 'in_flight', replay: false },
    };
  }
  const write = localWriteFor(toolName);
  if (!write) throw new NotImplementedInSliceError(`Local write for ${toolName || 'this tool'}`);
  await insertAudit(trx, {
    ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'EXECUTION_INTENT', resourceType: 'TOOL', resourceId: request.resource_id,
    decision: 'ALLOW', policyVersion: ev.policyVersion, payload: { operation: 'LOCAL_WRITE', tool: toolName, approval_id: approval?.id ?? null },
  });
  if (approval) {
    const consumed = await trx.updateTable('approvals').set({ status: 'CONSUMED', consumed_at: now }).where('id', '=', approval.id).where('status', '=', 'APPROVED').returning('id').execute();
    if (consumed.length !== 1) throw new RevalidationFailure(request.id, [finding('APPROVAL', 'APPROVAL_INVALIDATED')], 'APPROVAL_INVALIDATED', ev.policyVersion, ev.scopeValues); // R14.2
  }
  await applyLocalWrite(trx, write, request.id, material.params);
  await insertAudit(trx, {
    ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'TOOL_CALL', resourceType: 'TOOL', resourceId: request.resource_id, decision: 'ALLOW',
    payload: { tool: toolName, operation: material.operation, parameters: Object.fromEntries(Object.entries(material.params).filter(([k]) => write.parameters[k])), result_status: 'COMMITTED' },
  });
  const committed = await insertAudit(trx, {
    ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'EXECUTION_COMMITTED', resourceType: 'ACTION_REQUEST', resourceId: request.id,
    decision: 'ALLOW', policyVersion: ev.policyVersion, payload: { outcome: 'EXECUTED', operation: 'LOCAL_WRITE', tool: toolName },
  });
  await trx.updateTable('action_requests').set({ status: 'EXECUTED', previous_status: 'AUTHORIZED', primary_reason_code: null }).where('id', '=', request.id).execute();
  await trx.insertInto('execution_attempts').values({ attempt_id: attemptId, request_id: request.id, kind: 'LOCAL', outcome: 'COMMITTED', start_id: attemptId, created_at: now }).execute();
  const target = material.params[write.targetParameter];
  await trx.insertInto('operation_receipts').values({
    request_id: request.id, outcome_reference: committed.eventId, operation_type: write.operationType, completed_at: now, completion_status: 'COMPLETED', target_ref: target ?? null,
  }).execute();
  const receipt: Receipt = {
    request_id: request.id, outcome_reference: committed.eventId, operation_type: write.operationType, completed_at: now.toISOString(),
    completion_status: 'COMPLETED', ...(target ? { target_ref: target } : {}),
  };
  return {
    kind: 'business', httpStatus: 200,
    body: {
      request_id: request.id, decision: 'ALLOW', status: 'EXECUTED', primary_reason_code: null, explanation: explain(null), policy_version: ev.policyVersion,
      audit_event_id: committed.eventId, outcome_reference: committed.eventId, replay: false, receipt,
    },
  };
}

/** T_close (design 3.4): runs in its own short transaction after the commit-point transaction rolled back. */
async function close(
  deps: ExecuteDeps,
  input: ExecuteInput,
  args: { kind: 'REVALIDATION' | 'DETERMINISTIC'; requestId: string; attemptId: string; failure?: RevalidationFailure },
): Promise<ExecuteResult> {
  try {
    return await withExecutionTx(deps.db, 'close', async (trx) => {
      const request = await trx.selectFrom('action_requests').selectAll().where('id', '=', args.requestId).forUpdate().executeTakeFirstOrThrow();
      if (request.status !== 'AUTHORIZED') {
        // Another attempt already settled it. Report the committed state.
        const d = await describeRequest(trx as unknown as Db, request.id);
        return { kind: 'business', httpStatus: 200, body: statusBody(d!, true, { timeoutMs: deps.config.modelTimeoutMs, now: new Date() }) } satisfies BusinessResult;
      }
      const now = await serverNow(trx, deps.clock);
      const common = { requestId: request.id, correlationId: request.correlation_id, generation: request.environment_generation };
      const approval = await trx.selectFrom('approvals').select(['id', 'status']).where('request_id', '=', request.id).executeTakeFirst();
      let body: Record<string, unknown>;

      if (args.kind === 'REVALIDATION') {
        const f = args.failure!;
        const expired = f.primary === 'APPROVAL_EXPIRED';
        await trx.insertInto('decisions').values({
          id: uuidv7(), request_id: request.id, kind: 'REEVAL_COMMIT', decision: 'DENY', primary_code: f.primary, findings: JSON.stringify(f.findings),
          applicable_rule_set: '[]', rule_scope_values: JSON.stringify(f.scope), policy_version: f.policyVersion, decided_by: 'POLICY_ENGINE', created_at: now,
        }).execute();
        const status = expired ? 'EXPIRED' : 'DENIED';
        await trx.updateTable('action_requests').set({ status, previous_status: 'AUTHORIZED', primary_reason_code: f.primary }).where('id', '=', request.id).execute();
        if (approval?.status === 'APPROVED') {
          await trx.updateTable('approvals').set(expired ? { status: 'EXPIRED' } : { status: 'INVALIDATED', invalidation_reason: 'REVALIDATION_FAILED' }).where('id', '=', approval.id).execute();
        }
        await insertAudit(trx, {
          ...common, actorId: 'policy-engine', actorType: 'SYSTEM', action: 'REVALIDATION_FAILED', resourceType: 'ACTION_REQUEST', resourceId: request.id,
          decision: 'DENY', reasonCode: f.primary, findings: f.findings, policyVersion: f.policyVersion,
        });
        body = { request_id: request.id, decision: 'DENY', status, primary_reason_code: f.primary, explanation: explain(f.primary), policy_version: f.policyVersion, replay: false };
      } else {
        await trx.updateTable('action_requests').set({ status: 'FAILED', previous_status: 'AUTHORIZED', primary_reason_code: null }).where('id', '=', request.id).execute();
        if (approval?.status === 'APPROVED') {
          await trx.updateTable('approvals').set({ status: 'INVALIDATED', invalidation_reason: 'DETERMINISTIC_FAILURE' }).where('id', '=', approval.id).execute(); // not consumed (R31.11)
        }
        await insertAudit(trx, {
          ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'EXECUTION_FAILED', resourceType: 'ACTION_REQUEST', resourceId: request.id,
          payload: { reason: 'deterministic operation failure; no effect was applied' },
        });
        body = { request_id: request.id, decision: 'ALLOW', status: 'FAILED', primary_reason_code: null, explanation: 'The approved operation failed and nothing was applied. Submit a new request.', replay: false };
      }
      // References the start of THIS attempt when one was recorded (a local write). A hosted request that failed revalidation has none, and an attempt row older than 0009 never had one.
      await trx.insertInto('execution_attempts').values({
        attempt_id: args.attemptId, request_id: request.id, kind: 'LOCAL', outcome: 'ROLLED_BACK', created_at: now,
        start_id: sql<string | null>`(select start_id from usage_starts where start_id = ${args.attemptId})`,
      }).execute();
      return { kind: 'business', httpStatus: 200, body } satisfies BusinessResult;
    });
  } catch {
    // R31.12: if T_close cannot be written the request stays AUTHORIZED, and the next attempt runs a complete commit point.
    return transient('close_not_recorded', 'The attempt did not complete and could not be closed. The request is unchanged. Retry.');
  }
}
