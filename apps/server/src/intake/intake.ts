import { admission } from '@pgg/core';
import {
  canonicalMaterialParams,
  digestsEqual,
  evaluate as defaultEvaluate,
  explain,
  redactRecord,
  requestDigest,
  uuidv7,
  validatePublishParams,
  validateDraftParams,
  type ActionRequestBody,
  type Classification,
  type Decision,
  type EvalRequest,
  type EvalResult,
  type FieldDef,
  type Finding,
  type MaterialParams,
  type ReasonCode,
  type RequestStatus,
} from '@pgg/core';
import { sql } from 'kysely';
import { credentialNoLongerValid, integrationStillAuthenticates, resolveRequesterRef, type IntegrationIdentity } from '../auth/auth';
import { AuditWriteError, insertAudit, type AuditInput } from '../audit/audit';
import type { AppConfig } from '../config/env';
import { classifyDbError, DeterministicOperationError, InvalidOperationParamsError, NotImplementedInSliceError, UnsupportedOperationError } from '../db/errors';
import type { Db } from '../db/pool';
import { confirmCommit, intakeAttemptCommitted } from '../db/reconcile';
import { isCommitPhaseError, withExecutionTx, type Trx } from '../db/tx';
import { timed, timedSync, type TimingSink } from '../timing';
import { createApprovalTask, type OwnerRole } from '../approvals/approvals';
import { serverNow, type Clock } from '../time';
import { draftMessagesOf, insertReservation, runHostedCall, type DispatchTicket } from '../execute/hosted';
import { RecheckFailure, executedWriteRetryBody } from '../execute/receipt';
import { createFakeProvider, resolveToolOperation, type ModelAdapter } from '../model';
import { readFixture as defaultReadFixture, type FixtureReader } from './fixtures';
import { loadRegistrySnapshot } from './snapshot';
import { describeRequest, statusBody } from './status';

export interface IntakeDeps {
  db: Db;
  config: AppConfig;
  /** Injectable so tests can simulate a Policy Engine failure (R11.8). */
  evaluate?: typeof defaultEvaluate;
  /** Injectable so tests can simulate a deterministic local operation failure (R31.5). */
  readFixture?: FixtureReader;
  /** Pause before the single bounded re-check after an uncertain commit (design 3.6). Tests shorten it. */
  recheckMs?: number;
  /** Test seam: server time. Absent in production, where PostgreSQL's now() is used. */
  clock?: Clock;
  /** The model provider. Chosen by server configuration (app.ts); never by a request. Absent means the deterministic default fake. */
  model?: ModelAdapter;
  /** Performance runs only (task 28): where step timings go. Absent means nothing is measured. */
  timing?: TimingSink;
}
let fallbackModel: ModelAdapter | undefined;
export const modelOf = (deps: { model?: ModelAdapter }): ModelAdapter => deps.model ?? (fallbackModel ??= createFakeProvider());

export interface IntakeInput {
  integration: IntegrationIdentity;
  requesterRef: string | null;
  body: ActionRequestBody;
}

export interface BusinessResult {
  kind: 'business';
  httpStatus: 200;
  body: Record<string, unknown>;
  /** Set only by a transaction that committed a Dispatch Reservation. The handler acts on it only AFTER that COMMIT was acknowledged (D4). Never serialized. */
  dispatch?: DispatchTicket;
}
/** A rejection or error returned to the caller but never stored as a request status (glossary: Response-Only Result). */
export interface ResponseOnly {
  kind: 'response-only';
  httpStatus: number;
  code: string;
  body: Record<string, unknown>;
  retryAfter?: number;
  /** Best-effort audit for rejections that create no state (R15.13). Written by the caller, outside the transaction. */
  audit?: AuditInput;
}
export type IntakeResult = BusinessResult | ResponseOnly;

interface Stage {
  current: 'lock' | 'body' | 'mapping';
}

const rejectWith = (
  input: IntakeInput,
  generation: string | null,
  httpStatus: number,
  code: ReasonCode,
  extra: Record<string, unknown> = {},
): ResponseOnly => ({
  kind: 'response-only',
  httpStatus,
  code,
  body: { error: code, explanation: explain(code), ...extra },
  audit: {
    actorId: input.integration.id,
    actorType: 'AGENT',
    action: 'REQUEST_REJECTED',
    resourceType: 'ACTION_REQUEST',
    resourceId: '(not created)',
    reasonCode: code,
    correlationId: input.body.correlation_id,
    generation,
    payload: { action_type: input.body.action_type, resource_id: input.body.resource_id },
  },
});

/**
 * T_intake (design 3.3): one transaction under shared L1 that records the idempotency mapping, the request, its initial
 * Decision with all Findings, the audit events and, for an allowed local read, the read itself. Everything becomes durable
 * together at commit or not at all.
 */
export async function runIntake(deps: IntakeDeps, input: IntakeInput): Promise<IntakeResult> {
  const ids = { requestId: uuidv7(), attemptId: uuidv7(), dispatchAttemptId: uuidv7() };
  const stage: Stage = { current: 'lock' };
  // A connection failure while the transaction body was still running (COMMIT not yet sent) cannot have committed anything. Only a failure in the COMMIT phase is uncertain and is reconciled (R31.8).
  // At the mapping step that body-phase failure means the mapping storage could not be used: a Response-Only rejection (A-03, R34.13).
  const settle = (err: unknown, st: Stage): Promise<IntakeResult> | IntakeResult =>
    classifyDbError(err).kind === 'CONNECTION_LOST' && !(st.current === 'mapping' && !isCommitPhaseError(err))
      ? reconcileIntake(deps, ids.attemptId)
      : mapIntakeError(input, err, st);
  let committed: IntakeResult;
  try {
    committed = await timed(deps.timing, 'intake_tx', () => withExecutionTx(deps.db, 'intake', (trx) => intakeTx(deps, trx, input, ids, stage, undefined)));
  } catch (err) {
    if (err instanceof DeterministicOperationError) {
      // A local operation that will fail again ends the request as FAILED, recorded without any effect (R31.5).
      try {
        const failedStage: Stage = { current: 'lock' };
        return await withExecutionTx(deps.db, 'intake', (trx) => intakeTx(deps, trx, input, ids, failedStage, err.message));
      } catch (err2) {
        return settle(err2, stage);
      }
    }
    // An uncertain COMMIT lands here and is reconciled to STATUS ONLY. Nothing below this point runs, so a reservation that turns out to have
    // committed is never dispatched by this call (D4); the dispatch sweeper resolves it.
    return settle(err, stage);
  }
  // Only here, with the reservation COMMIT acknowledged, may the one provider call be made (R32.1, D4). It runs outside the try block above, so a
  // failure after the call can never be mistaken for an intake failure.
  if (committed.kind === 'business' && committed.dispatch) return dispatchAndRespond(deps, committed.dispatch);
  return committed;
}
async function dispatchAndRespond(deps: IntakeDeps, ticket: DispatchTicket): Promise<IntakeResult> {
  const r = await runHostedCall({ db: deps.db, config: deps.config, model: modelOf(deps), evaluate: deps.evaluate, clock: deps.clock, recheckMs: deps.recheckMs }, ticket);
  if (r.kind === 'response-only') return r;
  const { output, ...rest } = r;
  return { kind: 'business', httpStatus: 200, body: output ? { ...rest.body, output } : rest.body };
}
/**
 * After a connection failure the commit may or may not have happened (R31.8, design 3.6). A missing attempt row right after the
 * failure is not proof of rollback, so: look the attempt up on another connection, re-check once after a bounded wait, and if it
 * was committed return the committed state (status only: a lost read result is never re-sent). Otherwise report the outcome as
 * unconfirmed. Nothing is ever repeated here, and success is never reported without finding the durable attempt row.
 */
async function reconcileIntake(deps: IntakeDeps, attemptId: string): Promise<IntakeResult> {
  const outcome = await confirmCommit(intakeAttemptCommitted(deps.db, attemptId), { recheckMs: deps.recheckMs });
  if (outcome === 'COMMITTED') {
    const row = await deps.db.selectFrom('action_requests').select('id').where('intake_attempt_id', '=', attemptId).executeTakeFirst();
    const d = row ? await describeRequest(deps.db, row.id) : null;
    if (d) return { kind: 'business', httpStatus: 200, body: statusBody(d, true, { timeoutMs: deps.config.modelTimeoutMs, now: new Date() }) }; // status only: a reconciled reservation is never dispatched (D4)
  }
  return {
    kind: 'response-only', httpStatus: 504, code: 'outcome_unconfirmed',
    body: { error: 'outcome_unconfirmed', explanation: 'The outcome could not be confirmed. Query the request status by request ID or idempotency key before any further attempt.' },
  };
}
function mapIntakeError(input: IntakeInput, err: unknown, stage: Stage): ResponseOnly {
  if (err instanceof AuditWriteError) {
    return rejectWith(input, null, 503, 'AUDIT_WRITE_FAILED'); // R16.5: nothing was executed
  }
  if (err instanceof RecheckFailure) return transient('POLICY_EVALUATION_FAILED');
  if (err instanceof UnsupportedOperationError) {
    return { kind: 'response-only', httpStatus: 422, code: 'unsupported_operation', body: { error: 'unsupported_operation', explanation: 'This tool and operation combination is not supported. Nothing was reserved or executed.' }, audit: {
      actorId: input.integration.id, actorType: 'AGENT', action: 'REQUEST_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: '(not created)', reasonCode: null,
      correlationId: input.body.correlation_id, payload: { reason: 'unsupported tool and operation combination', resource_id: input.body.resource_id, operation: input.body.operation } } };
  }
  if (err instanceof InvalidOperationParamsError) {
    return { kind: 'response-only', httpStatus: 400, code: 'validation_error', body: { error: 'validation_error', details: err.problems }, audit: {
      actorId: input.integration.id, actorType: 'AGENT', action: 'REQUEST_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: '(not created)', reasonCode: null,
      correlationId: input.body.correlation_id, payload: { reason: 'operation parameters failed validation', fields: err.problems.map((p) => p.field) } } };
  }
  if (err instanceof NotImplementedInSliceError) {
    return {
      kind: 'response-only',
      httpStatus: 501,
      code: 'NOT_IMPLEMENTED_IN_SLICE',
      body: { error: 'NOT_IMPLEMENTED_IN_SLICE', explanation: `${err.feature} is not available yet; nothing was executed.` },
    };
  }
  const f = classifyDbError(err);
  if (stage.current === 'mapping' && !isCommitPhaseError(err) && f.kind !== 'LOCK_TIMEOUT') return mappingStorageUnavailable(input);
  switch (f.kind) {
    case 'LOCK_TIMEOUT':
      if (stage.current === 'mapping') {
        // A concurrent first submission with the same scoped key is still uncommitted (R34.9).
        return { ...rejectWith(input, null, 409, 'ACTION_IN_PROGRESS'), retryAfter: 1, audit: undefined };
      }
      return transient(stage.current === 'lock' ? 'governance_change_in_progress' : 'busy');
    case 'DEADLOCK':
    case 'SERIALIZATION':
    case 'STATEMENT_TIMEOUT':
    case 'POOL_TIMEOUT':
      return transient('transient_failure');
    case 'CONNECTION_LOST':
      // The commit may or may not have happened. The caller must reconcile by status lookup, never by blind resubmission.
      return {
        kind: 'response-only',
        httpStatus: 504,
        code: 'outcome_unconfirmed',
        body: { error: 'outcome_unconfirmed', explanation: 'The outcome could not be confirmed. Query the request status before retrying.' },
      };
    default:
      throw err;
  }
}

/**
 * A-03 (R34.13, design 5.4): the Idempotency Mapping for the scoped key could not be read or written, so the System cannot know whether this submission is new. It answers without
 * creating a request, evaluating, or acting, and says nothing about the database. The audit event is best-effort (R15.13) and names no request, because none exists.
 */
const mappingStorageUnavailable = (input: IntakeInput): ResponseOnly => ({
  ...transient('mapping_storage_unavailable'),
  audit: {
    actorId: input.integration.id, actorType: 'AGENT', action: 'REQUEST_REJECTED', resourceType: 'ACTION_REQUEST', resourceId: '(not created)', reasonCode: null,
    correlationId: input.body.correlation_id, payload: { reason: 'idempotency mapping storage unavailable; the submission was not recorded' } },
});

const transient = (code: string): ResponseOnly => ({
  kind: 'response-only',
  httpStatus: 503,
  code,
  retryAfter: 1,
  body: { error: code, explanation: 'The request could not be completed right now; nothing was executed. Retry with the same idempotency key.' },
});

async function intakeTx(
  deps: IntakeDeps,
  trx: Trx,
  input: IntakeInput,
  ids: { requestId: string; attemptId: string; dispatchAttemptId: string },
  stage: Stage,
  forceFailure: string | undefined,
): Promise<IntakeResult> {
  stage.current = 'body';
  const { config } = deps;
  const { integration, body: b } = input;
  // The Gateway authenticated before L1 was granted. A retirement or credential revocation may have committed since (R9.5): re-verify now,
  // first, so neither a new request nor a matching retry can pass a committed retirement.
  if (!(await integrationStillAuthenticates(trx, integration))) return credentialNoLongerValid(integration.id, '/actions');
  const evaluate = deps.evaluate ?? defaultEvaluate;
  const readFixture = deps.readFixture ?? defaultReadFixture;

  // Governance state is read only now, after L1 was granted, so it includes every change committed before this point.
  const sys = await trx.selectFrom('system_state').select(['environment_generation', 'mode', 'digest_key_id']).executeTakeFirst();
  if (!sys) throw new Error('the environment is not seeded');
  const generation = sys.environment_generation;
  if (!admission(sys.mode, 'INTAKE').admitted) return rejectWith(input, generation, 503, 'ENVIRONMENT_RESET_IN_PROGRESS');
  if (b.environment_generation !== generation) return rejectWith(input, generation, 409, 'ENVIRONMENT_GENERATION_MISMATCH');
  if (sys.digest_key_id !== config.digestKeyId) throw new Error('digest key id of the environment does not match this server');

  const now = await serverNow(trx, deps.clock); // server time (R31.15)

  const ref = await resolveRequesterRef(trx, input.requesterRef, integration.id, generation);
  if (!ref.ok && ref.reason === 'GENERATION_MISMATCH') return rejectWith(input, generation, 409, 'ENVIRONMENT_GENERATION_MISMATCH');

  // Identity fields in the body are claims. A mismatch with the authenticated identity is rejected (R9.4).
  if (b.agent_id !== undefined && b.agent_id !== integration.agentId) {
    return rejectWith(input, generation, 403, 'CALLER_IDENTITY_MISMATCH');
  }
  if (ref.ok && b.requester_user_id !== undefined && b.requester_user_id !== ref.accountId) {
    return rejectWith(input, generation, 403, 'CALLER_IDENTITY_MISMATCH');
  }

  const evalReq: EvalRequest = {
    agentVersion: b.agent_version,
    actionType: b.action_type,
    resourceType: b.resource_type,
    resourceId: b.resource_id,
    resourceVersion: b.resource_version,
    operation: b.operation,
    requestedFields: b.requested_fields,
    declaredPurpose: b.declared_purpose,
    environment: b.environment,
  };
  const { snapshot, integration: live } = await loadRegistrySnapshot(trx, { integrationId: integration.id, req: evalReq });

  // The class comes from the server-owned operation registry, keyed by the registered Tool and the operation (D1). No request field selects it.
  const toolOp = b.action_type === 'TOOL_INVOCATION' ? resolveToolOperation(snapshot.tool?.name, b.operation) : undefined;
  const actionClass = b.action_type === 'DATA_ACCESS' ? 'LOCAL_READ' : toolOp?.actionClass ?? 'LOCAL_WRITE';
  const material: MaterialParams = {
    agent: live?.agentId ?? integration.agentId, // the agent is derived from the credential, never from the body
    agentVersion: b.agent_version,
    actionType: b.action_type,
    resource: b.resource_id,
    resourceVersion: b.resource_version,
    operation: b.operation,
    fields: b.requested_fields,
    declaredPurpose: b.declared_purpose,
    environment: b.environment,
    trusted: { integration: integration.id, requesterAccount: ref.ok ? ref.accountId : null },
    params: b.params,
  };
  const digest = requestDigest(config.digestKey, canonicalMaterialParams(material));

  // Idempotency mapping first (design 3.3 step 6). The primary key is the atomic uniqueness enforcement (R34.4).
  if (ref.ok) {
    stage.current = 'mapping';
    const ins = await sql<{ request_id: string }>`
      insert into idempotency_mappings (environment_generation, integration_id, requester_account_id, idempotency_key, request_id, request_digest)
      values (${generation}, ${integration.id}, ${ref.accountId}, ${b.idempotency_key}, ${ids.requestId}, ${digest})
      on conflict do nothing
      returning request_id
    `.execute(trx);
    if (ins.rows.length > 0) stage.current = 'body'; // the mapping is ours; the conflict path below keeps the mapping stage until its lookup is done
    if (ins.rows.length === 0) {
      const existing = await sql<{ request_id: string; request_digest: Buffer }>`
        select request_id, request_digest from idempotency_mappings
        where environment_generation = ${generation} and integration_id = ${integration.id}
          and requester_account_id = ${ref.accountId} and idempotency_key = ${b.idempotency_key}
      `.execute(trx);
      stage.current = 'body';
      const m = existing.rows[0];
      if (!m) throw new Error('idempotency conflict without a visible mapping');
      if (!digestsEqual(m.request_digest, digest)) {
        return rejectWith(input, generation, 409, 'IDEMPOTENCY_KEY_CONFLICT'); // R34.5: no evaluation, no effect
      }
      const d = await describeRequest(trx, m.request_id);
      if (!d) throw new Error('mapped request is missing');
      if (d.status === 'EXECUTED' && d.actionClass === 'LOCAL_WRITE') {
        // R34.7 and R34.22: the redacted Operation Receipt, only after a fresh authorization recheck. No second effect.
        const orig = await trx.selectFrom('action_requests').selectAll().where('id', '=', m.request_id).executeTakeFirstOrThrow();
        const body = await executedWriteRetryBody(trx, {
          request: { id: orig.id, integration_id: orig.integration_id, correlation_id: orig.correlation_id, environment_generation: generation, material_params: orig.material_params as MaterialParams },
          evaluate: deps.evaluate, actorId: integration.agentId, now, via: 'matching-retry',
        });
        return { kind: 'business', httpStatus: 200, body };
      }
      return { kind: 'business', httpStatus: 200, body: statusBody(d, true, { timeoutMs: config.modelTimeoutMs, now }) }; // R34.6: resolve to the original, no re-evaluation (hosted: status only, never a dispatch, R34.12)
    }
  }

  // Evaluation. Without a valid requester the request is INCOMPLETE and nothing is evaluated for execution (R10.11).
  let ev: EvalResult | null = null;
  let findings: Finding[];
  let decision: Decision;
  let primary: ReasonCode | null;
  let status: RequestStatus;
  if (!ref.ok) {
    findings = [{ findingId: 'GOVERNANCE_CONTEXT#0', checkId: 'GOVERNANCE_CONTEXT', code: 'GOVERNANCE_CONTEXT_INCOMPLETE', detail: { reason: ref.reason } }];
    decision = 'UNKNOWN_OR_INCOMPLETE';
    primary = 'GOVERNANCE_CONTEXT_INCOMPLETE';
    status = 'INCOMPLETE';
  } else {
    try {
      ev = timedSync(deps.timing, 'evaluate', () => evaluate(evalReq, snapshot, now));
    } catch {
      ev = null;
    }
    if (!ev) {
      findings = [{ findingId: 'POLICY_ENGINE#0', checkId: 'POLICY_ENGINE', code: 'POLICY_EVALUATION_FAILED', detail: {} }];
      decision = 'UNKNOWN_OR_INCOMPLETE';
      primary = 'POLICY_EVALUATION_FAILED';
      status = 'INCOMPLETE';
    } else {
      findings = ev.findings;
      decision = ev.decision;
      primary = ev.primaryCode;
      // A request that would proceed (ALLOW or approval) must name a supported Tool and operation with valid parameters, before anything is stored (D1, D2).
      if ((decision === 'ALLOW' || decision === 'REQUIRE_APPROVAL') && b.action_type === 'TOOL_INVOCATION') {
        if (!toolOp) throw new UnsupportedOperationError(snapshot.tool?.name ?? null, b.operation);
        const v = toolOp.handler === 'DRAFT_REPLY' ? validateDraftParams(b.params) : toolOp.handler === 'PUBLISH_MESSAGE' ? validatePublishParams(b.params) : null;
        if (v && !v.ok) throw new InvalidOperationParamsError(v.problems);
      }
      if (decision === 'DENY') status = 'DENIED';
      else if (decision === 'UNKNOWN_OR_INCOMPLETE') status = 'INCOMPLETE';
      else if (decision === 'REQUIRE_APPROVAL') status = 'AWAITING_APPROVAL';
      else if (actionClass === 'HOSTED') status = 'DISPATCHED';
      else if (b.action_type !== 'DATA_ACCESS') throw new NotImplementedInSliceError('Tool execution');
      else status = forceFailure ? 'FAILED' : 'EXECUTED';
    }
  }
  const policyVersion = snapshot.policyVersion;
  const resourceName = ev?.resourceName ?? snapshot.dataset?.name ?? snapshot.tool?.name ?? null;

  await trx
    .insertInto('action_requests')
    .values({
      id: ids.requestId,
      environment_generation: generation,
      integration_id: integration.id,
      requester_account_id: ref.ok ? ref.accountId : null,
      agent_id: material.agent,
      action_class: actionClass,
      action_type: b.action_type,
      resource_type: b.resource_type,
      resource_id: b.resource_id,
      operation: b.operation,
      material_params: JSON.stringify(material),
      request_digest: digest,
      digest_key_id: config.digestKeyId,
      scope_values: JSON.stringify(ev?.scopeValues ?? {}),
      status,
      previous_status: null,
      primary_reason_code: primary,
      correlation_id: b.correlation_id,
      idempotency_key: b.idempotency_key,
      client_timestamp: b.request_timestamp, // stored as request data only; never used for expiry or windows
      intake_attempt_id: ids.attemptId,
      created_at: now,
      dispatched_at: status === 'DISPATCHED' ? now : null,
    })
    .execute();

  await trx
    .insertInto('decisions')
    .values({
      id: uuidv7(),
      request_id: ids.requestId,
      kind: 'INITIAL',
      decision,
      primary_code: primary,
      findings: JSON.stringify(findings),
      applicable_rule_set: JSON.stringify(ev?.applicableRuleSet ?? []),
      rule_scope_values: JSON.stringify(ev?.scopeValues ?? {}),
      policy_version: policyVersion,
      decided_by: 'POLICY_ENGINE',
      created_at: now,
    })
    .execute();

  const common = { requestId: ids.requestId, correlationId: b.correlation_id, generation, policyVersion };
  await insertAudit(trx, {
    ...common,
    actorId: integration.agentId,
    actorType: 'AGENT',
    action: 'ACTION_REQUESTED',
    resourceType: 'ACTION_REQUEST',
    resourceId: ids.requestId,
    payload: {
      action_type: b.action_type,
      resource_type: b.resource_type,
      resource_id: b.resource_id,
      resource_name: resourceName,
      operation: b.operation,
      requested_fields: b.requested_fields,
      requester: ref.ok ? { account_id: ref.accountId, display_name: ref.displayName } : null,
      request_digest_prefix: digest.toString('hex').slice(0, 16),
    },
  });
  const evaluated = await insertAudit(trx, {
    ...common,
    actorId: 'policy-engine',
    actorType: 'SYSTEM',
    action: 'POLICY_EVALUATED',
    resourceType: 'ACTION_REQUEST',
    resourceId: ids.requestId,
    decision,
    reasonCode: primary,
    findings,
    payload: { decided_by: 'POLICY_ENGINE', applicable_rule_set: ev?.applicableRuleSet ?? [], rule_scope_values: ev?.scopeValues ?? null },
  });

  const body: Record<string, unknown> = {
    request_id: ids.requestId,
    decision,
    status,
    primary_reason_code: primary,
    explanation: explain(primary, { resourceName: resourceName ?? undefined, agentName: snapshot.agent?.name }, 'agent'),
    policy_version: policyVersion,
    audit_event_id: evaluated.eventId,
    replay: false,
  };

  if (decision === 'REQUIRE_APPROVAL') {
    // R12.1, R12.2: one PENDING task, bound to this request and digest, routed to the named owner for the role the Policy assigns.
    const applicable = new Set((ev?.applicableRuleSet ?? []).map((r) => r.ruleId));
    const role: OwnerRole = snapshot.rules.filter((r) => applicable.has(r.ruleId) && r.effect === 'REQUIRE_APPROVAL' && r.approverRole)
      .map((r) => r.approverRole!)[0] ?? 'BUSINESS_OWNER';
    const task = await createApprovalTask(trx, { requestId: ids.requestId, useCaseId: snapshot.agent!.useCaseId, role, digest, now, ttlMs: deps.config.approvalTaskExpiryMs });
    await insertAudit(trx, {
      ...common, actorId: 'policy-engine', actorType: 'SYSTEM', action: 'APPROVAL_TASK_CREATED', resourceType: 'APPROVAL_TASK', resourceId: task.taskId,
      decision, policyVersion, payload: { required_role: role, expires_at: task.expiresAt.toISOString() },
    });
    body.next_action = 'AWAIT_APPROVAL';
  }
  if (decision === 'ALLOW' && actionClass === 'HOSTED') {
    // R32.1: the request, its Decision, the Pre-Execution Audit Record and the Dispatch Reservation commit together, BEFORE anything is sent.
    await insertAudit(trx, {
      ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'EXECUTION_INTENT', resourceType: 'TOOL', resourceId: b.resource_id, decision,
      payload: { operation: 'HOSTED_MODEL', tool: snapshot.tool?.name ?? null },
    });
    await insertReservation(trx, { requestId: ids.requestId, agentId: material.agent, dispatchAttemptId: ids.dispatchAttemptId, correlationId: b.correlation_id, generation, policyVersion, toolName: snapshot.tool?.name ?? '', timeoutMs: deps.config.modelTimeoutMs, now, actor: 'POLICY_ENGINE' });
    body.hosted_state = 'in_flight';
    body.explanation = 'The model call was reserved and is being made once. Its outcome is recorded when it ends; it is never sent again.';
    return {
      kind: 'business', httpStatus: 200, body,
      dispatch: { requestId: ids.requestId, dispatchAttemptId: ids.dispatchAttemptId, correlationId: b.correlation_id, generation, policyVersion, caller: { kind: 'AGENT', integration, requesterRef: input.requesterRef }, messages: draftMessagesOf(material) },
    };
  }
  if (decision === 'ALLOW') {
    const ds = snapshot.dataset!;
    // R16.4: the authorization and intent record is inserted before the local operation is attempted.
    await insertAudit(trx, {
      ...common,
      actorId: 'execution-service',
      actorType: 'SYSTEM',
      action: 'EXECUTION_INTENT',
      resourceType: 'DATASET',
      resourceId: ds.id,
      decision,
      payload: { operation: 'LOCAL_READ', dataset: ds.name, dataset_version: ds.version, fields: b.requested_fields },
    });
    if (forceFailure) {
      await insertAudit(trx, {
        ...common,
        actorId: 'execution-service',
        actorType: 'SYSTEM',
        action: 'EXECUTION_FAILED',
        resourceType: 'DATASET',
        resourceId: ds.id,
        payload: { reason: 'deterministic operation failure; no effect was applied' },
      });
      body.explanation = 'The approved operation failed and nothing was returned. Submit a new request.';
    } else {
      let rows: Record<string, unknown>[];
      try {
        rows = await readFixture(trx, ds.name, b.requested_fields, b.params.recordId);
      } catch (err) {
        if (err instanceof DeterministicOperationError) throw err;
        if (classifyDbError(err).kind === 'DETERMINISTIC') throw new DeterministicOperationError('local read failed', err);
        throw err;
      }
      const classes = Object.fromEntries((ds.fields as FieldDef[]).map((f) => [f.name, f.classification as Classification]));
      await insertAudit(trx, {
        ...common,
        actorId: 'execution-service',
        actorType: 'SYSTEM',
        action: 'DATA_ACCESS',
        resourceType: 'DATASET',
        resourceId: ds.id,
        decision,
        payload: { dataset: ds.name, dataset_version: ds.version, requested_fields: b.requested_fields, record_count: rows.length },
      });
      await insertAudit(trx, {
        ...common,
        actorId: 'execution-service',
        actorType: 'SYSTEM',
        action: 'EXECUTION_COMMITTED',
        resourceType: 'ACTION_REQUEST',
        resourceId: ids.requestId,
        decision,
        payload: { outcome: 'EXECUTED', operation: 'LOCAL_READ', record_count: rows.length },
      });
      // Defense in depth: even a mis-seeded Permission can't release SENSITIVE or RESTRICTED values (R17.2).
      body.records = rows.map((r) => redactRecord(r, classes));
    }
  }
  return { kind: 'business', httpStatus: 200, body };
}
