import { PROMPT_TEMPLATE_VERSION, buildDraftMessages, checkDraft, uuidv7, validateDraftParams, type DraftCheck, type MaterialParams, type ModelMessage, type evaluate as defaultEvaluate } from '@pgg/core';
import { sql } from 'kysely';
import { latestMonitoringConfig, latestPhraseList } from '../monitor/settings';
import { AuditWriteError, insertAudit } from '../audit/audit';
import type { AppConfig } from '../config/env';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import { confirmCommit } from '../db/reconcile';
import { assertNoGovernedTransaction, isCommitPhaseError, withExecutionTx, type Trx } from '../db/tx';
import type { BusinessResult, ResponseOnly } from '../intake/intake';
import { describeRequest, statusBody } from '../intake/status';
import type { ModelAdapter, AdapterOutcome } from '../model/adapter';
import { sha256Hex } from '../security/hash';
import { serverNow, type Clock } from '../time';
import { runRelease, type ReleaseCaller, type ReleaseResult } from './release';
import { insertUsageStart } from './usage-start';
// The Hosted Model Operation (R32): reservation rows, the single provider call, and result recording (design 6.1, S4 amendments D4 and D5).
// A provider call happens ONLY here, in `runHostedCall`, and ONLY from a ticket that a handler received after its reservation COMMIT was
// acknowledged. Nothing that reconciles an uncertain commit, nothing in the release module and nothing in a sweeper imports the adapter.
/** What the handler needs after an acknowledged reservation commit. Never serialized, never returned to a caller. */
export interface DispatchTicket {
  requestId: string;
  dispatchAttemptId: string;
  correlationId: string;
  generation: string;
  policyVersion: string;
  caller: Extract<ReleaseCaller, { kind: 'AGENT' }>;
  messages: ModelMessage[];
}
export interface HostedDeps {
  db: Db;
  config: AppConfig;
  model: ModelAdapter;
  evaluate?: typeof defaultEvaluate;
  clock?: Clock;
  /** Pause before the bounded re-check after an ambiguous result COMMIT (as for every other uncertain commit). Tests shorten it. */
  recheckMs?: number;
}
/** The number of times the RECORDING of a result is attempted (D5). The provider call itself is never repeated. */
export const RESULT_RECORD_ATTEMPTS = 3;
export const SWEEP_GRACE_MS = 15_000;
/** The drafting messages, built only from the immutable Material Parameters of the request (D2). Throws if they are not a valid drafting payload. */
export function draftMessagesOf(material: MaterialParams): ModelMessage[] {
  const v = validateDraftParams(material.params);
  if (!v.ok) throw new Error('stored drafting parameters are not valid');
  return buildDraftMessages(v.value);
}
/**
 * The Dispatch Reservation rows, written inside the caller's transaction (T_intake for an ALLOW decision, T_reserve for an AUTHORIZED request).
 * The dispatch row's attempt ID IS the durable dispatch attempt identity that every later outcome row references (D6). The unique indexes make a
 * second dispatch row for the request impossible whatever code tried to write it.
 */
export async function insertReservation(
  trx: Trx,
  a: { requestId: string; agentId: string; dispatchAttemptId: string; correlationId: string; generation: string; policyVersion: string; toolName: string; timeoutMs: number; now: Date; actor: string },
): Promise<void> {
  // The invocation start and its price (D3) are written first, in this same transaction, so the DISPATCHED row can reference them and no dispatch exists without them.
  await insertUsageStart(trx, { startId: a.dispatchAttemptId, requestId: a.requestId, agentId: a.agentId, kind: 'MODEL', startedAt: a.now });
  await trx.insertInto('execution_attempts').values({ attempt_id: a.dispatchAttemptId, request_id: a.requestId, kind: 'HOSTED', outcome: 'DISPATCHED', start_id: a.dispatchAttemptId, created_at: a.now }).execute();
  await trx.insertInto('dispatch_leases').values({ request_id: a.requestId, dispatch_attempt_id: a.dispatchAttemptId, owner_process: `pid-${process.pid}`, heartbeat_at: a.now }).execute();
  await insertAudit(trx, {
    requestId: a.requestId, correlationId: a.correlationId, generation: a.generation, policyVersion: a.policyVersion,
    actorId: 'execution-service', actorType: 'SYSTEM', action: 'DISPATCH_RESERVED', resourceType: 'ACTION_REQUEST', resourceId: a.requestId, decision: 'ALLOW',
    // Metadata only: no prompt text, no ticket content (D2). The prompt template version is recorded so a later reader knows which fixed text was used.
    payload: { operation: 'HOSTED_MODEL', tool: a.toolName, dispatch_attempt_id: a.dispatchAttemptId, prompt_template_version: PROMPT_TEMPLATE_VERSION, model_timeout_ms: a.timeoutMs, authorized_by: a.actor },
  });
}
// ---------------------------------------------------------------------------------------------------------------------------------------
// T_result
// ---------------------------------------------------------------------------------------------------------------------------------------
export type Recorded =
  | { state: 'RESULT_RECORDED' | 'FAILED' | 'OUTCOME_UNKNOWN' | 'LATE'; check?: DraftCheck }
  | { state: 'UNRECORDED'; error: string };
const outcomeRowOf = (o: AdapterOutcome): 'SUCCEEDED' | 'PROVIDER_FAILED' | 'UNKNOWN' => (o.kind === 'COMPLETED' ? 'SUCCEEDED' : o.kind === 'FAILED' ? 'PROVIDER_FAILED' : 'UNKNOWN');
const outcomeClass = (o: AdapterOutcome): string => (o.kind === 'COMPLETED' ? 'COMPLETED' : o.kind === 'FAILED' ? o.failure : 'UNKNOWN');
/** The structured, redacted summary of R15.7 and D2: operation, outcome class, output length and digest, draft-check version and results. */
function summaryOf(o: AdapterOutcome, check?: DraftCheck) {
  return {
    operation: 'DRAFT_REPLY',
    outcome_class: outcomeClass(o),
    ...(o.kind === 'UNKNOWN' ? { cause: o.cause } : {}),
    ...(o.kind === 'COMPLETED' ? { output_length: o.text.length, output_sha256: sha256Hex(o.text) } : {}),
    ...(check ? { draft_check: { phrase_list_version: check.phraseListVersion, length_ok: check.lengthOk, phrase_match_count: check.phraseMatches.length, failing: check.failing } } : {}),
  };
}
const stateOfRow = (o: string): 'RESULT_RECORDED' | 'FAILED' | 'OUTCOME_UNKNOWN' => (o === 'SUCCEEDED' ? 'RESULT_RECORDED' : o === 'PROVIDER_FAILED' ? 'FAILED' : 'OUTCOME_UNKNOWN');
async function resultTx(deps: HostedDeps, trx: Trx, t: DispatchTicket, outcome: AdapterOutcome): Promise<Recorded> {
  const now = await serverNow(trx, deps.clock);
  const request = await trx.selectFrom('action_requests').select(['id', 'status', 'correlation_id', 'environment_generation']).where('id', '=', t.requestId).forUpdate().executeTakeFirstOrThrow(); // L2, waiting
  const common = { requestId: t.requestId, correlationId: request.correlation_id, generation: request.environment_generation, policyVersion: t.policyVersion };
  const existing = await trx.selectFrom('execution_attempts').select('outcome').where('dispatch_attempt_id', '=', t.dispatchAttemptId).executeTakeFirst();
  if (existing) {
    // Either an earlier write of THIS result already committed (its acknowledgement was lost), or the sweeper recorded OUTCOME_UNKNOWN first.
    if (existing.outcome === 'UNKNOWN' && outcome.kind !== 'UNKNOWN') {
      // The sweeper won: OUTCOME_UNKNOWN stays, and ONLY sanitized late-result metadata is written. The late output is never stored (R32.9).
      const ins = await sql`insert into late_results (id, request_id, dispatch_attempt_id, received_at, summary)
        values (${uuidv7()}, ${t.requestId}, ${t.dispatchAttemptId}, ${now}, ${JSON.stringify(summaryOf(outcome))}::jsonb) on conflict (dispatch_attempt_id) do nothing`.execute(trx);
      if (Number(ins.numAffectedRows ?? 0) === 1) {
        await insertAudit(trx, { ...common, actorId: 'execution-service', actorType: 'SYSTEM', action: 'HOSTED_LATE_RESULT', resourceType: 'ACTION_REQUEST', resourceId: t.requestId, payload: { ...summaryOf(outcome), dispatch_attempt_id: t.dispatchAttemptId, released: false } });
      }
      return { state: 'LATE' };
    }
    return { state: stateOfRow(existing.outcome) }; // idempotent: this result was already recorded, and it is NOT late
  }
  if (request.status !== 'DISPATCHED') throw new Error('request is not DISPATCHED and has no recorded outcome'); // cannot happen: fail closed, retried, then left for the sweeper
  const kind = outcomeRowOf(outcome);
  // D8: the ACTIVE phrase list and length bounds are read here, inside the result transaction (shared L1), so a configuration edit, which takes exclusive L1, lands entirely before or
  // entirely after this result. The exact list version and configuration version are stored with the check and never rewritten. Reading them is not a provider call and not output access.
  const active = outcome.kind === 'COMPLETED' ? { cfg: await latestMonitoringConfig(trx), list: await latestPhraseList(trx) } : undefined;
  const check = outcome.kind === 'COMPLETED' && active
    ? checkDraft(outcome.text, {
        phrases: active.list.phrases, phraseListVersion: active.list.versionId,
        minLength: active.cfg.config.checks['MON-OUTPUT-CHECK'].min_length, maxLength: active.cfg.config.checks['MON-OUTPUT-CHECK'].max_length,
      })
    : undefined;
  const status = outcome.kind === 'COMPLETED' ? 'RESULT_RECORDED' : outcome.kind === 'FAILED' ? 'FAILED' : 'OUTCOME_UNKNOWN';
  const u = await trx.updateTable('action_requests').set({ status, previous_status: 'DISPATCHED', primary_reason_code: null }).where('id', '=', t.requestId).where('status', '=', 'DISPATCHED').executeTakeFirst();
  if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked');
  await trx.insertInto('execution_attempts').values({ attempt_id: uuidv7(), request_id: t.requestId, kind: 'HOSTED', outcome: kind, dispatch_attempt_id: t.dispatchAttemptId, created_at: now }).execute();
  if (outcome.kind === 'COMPLETED' && check) {
    await trx.insertInto('model_outputs').values({ request_id: t.requestId, dispatch_attempt_id: t.dispatchAttemptId, output: outcome.text, output_sha256: sha256Hex(outcome.text), stored_at: now }).execute();
    await trx.insertInto('draft_checks').values({
      request_id: t.requestId, dispatch_attempt_id: t.dispatchAttemptId, output_length: check.length, length_ok: check.lengthOk, phrase_matches: JSON.stringify(check.phraseMatches),
      phrase_list_version: check.phraseListVersion, template_version: PROMPT_TEMPLATE_VERSION, failing: check.failing, created_at: now, check_config_version: active!.cfg.version,
    }).execute();
  }
  await trx.updateTable('dispatch_leases').set({ released_at: now }).where('request_id', '=', t.requestId).execute();
  await insertAudit(trx, {
    ...common, actorId: 'execution-service', actorType: 'SYSTEM',
    action: outcome.kind === 'COMPLETED' ? 'HOSTED_RESULT_RECORDED' : outcome.kind === 'FAILED' ? 'HOSTED_RESULT_FAILED' : 'HOSTED_OUTCOME_UNKNOWN',
    resourceType: 'ACTION_REQUEST', resourceId: t.requestId, payload: { ...summaryOf(outcome, check), dispatch_attempt_id: t.dispatchAttemptId },
  });
  return { state: status, check };
}
/** True when durable evidence of this dispatch attempt's outcome exists. A probe that fails counts as "not found yet", never as "rolled back". */
const outcomeRecorded = (db: Db, dispatchAttemptId: string) => async (): Promise<boolean> =>
  (await sql<{ n: number }>`select 1 as n from execution_attempts where dispatch_attempt_id = ${dispatchAttemptId}`.execute(db)).rows.length > 0;
/**
 * Records the result: a small FINITE number of attempts (RESULT_RECORD_ATTEMPTS), keyed by the durable dispatch attempt ID so every attempt is
 * idempotent. After an ambiguous COMMIT the durable evidence is read BEFORE any further write. If recording stays unavailable the request is left
 * DISPATCHED for the dispatch sweeper (R32.7). Nothing here, or after it, can call the provider again.
 */
export async function recordResult(deps: HostedDeps, t: DispatchTicket, outcome: AdapterOutcome): Promise<Recorded> {
  let lastError = 'none';
  for (let i = 0; i < RESULT_RECORD_ATTEMPTS; i += 1) {
    try {
      return await withExecutionTx(deps.db, 'result', (trx) => resultTx(deps, trx, t, outcome));
    } catch (err) {
      const f = classifyDbError(err);
      lastError = err instanceof AuditWriteError ? 'AUDIT_WRITE_FAILED' : f.kind;
      if (f.kind === 'CONNECTION_LOST' || isCommitPhaseError(err)) {
        const found = await confirmCommit(outcomeRecorded(deps.db, t.dispatchAttemptId), { recheckMs: deps.recheckMs });
        if (found === 'COMMITTED') {
          const row = await deps.db.selectFrom('execution_attempts').select('outcome').where('dispatch_attempt_id', '=', t.dispatchAttemptId).executeTakeFirst().catch(() => undefined);
          if (row) return { state: stateOfRow(row.outcome) };
        }
        continue;
      }
      if (err instanceof AuditWriteError || f.transient) continue; // unavailable right now: try again, a finite number of times
      break; // not transient: stop and leave the request DISPATCHED for the sweeper
    }
  }
  return { state: 'UNRECORDED', error: lastError };
}
// ---------------------------------------------------------------------------------------------------------------------------------------
// The one provider call, then the result, then the first release (original call)
// ---------------------------------------------------------------------------------------------------------------------------------------
export type HostedResult = (BusinessResult & { output?: { text: string; sha256: string } }) | ResponseOnly;
/**
 * The original call of a hosted request: ONE provider call, the result recording, and the first release attempt. It is invoked only by the
 * handler that saw its reservation COMMIT acknowledged. The answer is always honest about what is known.
 */
export async function runHostedCall(deps: HostedDeps, t: DispatchTicket): Promise<HostedResult> {
  assertNoGovernedTransaction(); // no database transaction is open here (R32.3); the adapter checks again
  const outcome = await deps.model.complete(t.messages);
  const rec = await recordResult(deps, t, outcome);
  const now = await serverNow(deps.db, deps.clock);
  const statusOnly = async (hostedOverride?: string): Promise<BusinessResult> => {
    const d = await describeRequest(deps.db, t.requestId);
    const body = statusBody(d!, false, { timeoutMs: deps.config.modelTimeoutMs, now });
    return { kind: 'business', httpStatus: 200, body: hostedOverride ? { ...body, hosted_state: hostedOverride, explanation: body.explanation } : body };
  };
  if (rec.state === 'RESULT_RECORDED') {
    const released: ReleaseResult = await runRelease({ db: deps.db, config: deps.config, evaluate: deps.evaluate, clock: deps.clock }, { caller: t.caller, requestId: t.requestId });
    if (released.kind === 'response-only') {
      // The result is stored and pending release; this attempt could not complete (or the credential stopped being valid). The caller can request the release again.
      if (released.httpStatus === 401) return released;
      const s = await statusOnly();
      return { ...s, body: { ...s.body, release: 'NOT_COMPLETED', release_error: released.code } };
    }
    return released;
  }
  if (rec.state === 'UNRECORDED') {
    // R32.7: the result could not be recorded, so the request stays DISPATCHED and is treated as OUTCOME_UNKNOWN. The model is never called again.
    return statusOnly('outcome_unknown');
  }
  return statusOnly();
}
