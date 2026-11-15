import { admission } from '@pgg/core';
import { digestsEqual, explain, uuidv7, type ReasonCode } from '@pgg/core';
import { sql } from 'kysely';
import { AuditWriteError, insertAudit } from '../audit/audit';
import { DEFAULT_APPROVAL_TASK_EXPIRY_HOURS, DEFAULT_APPROVAL_VALIDITY_MINUTES, type AppConfig } from '../config/env';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import { withExecutionTx, type Trx } from '../db/tx';
import { operationParameters, parametersVisible } from '../intake/local-writes';
import { serverNow, type Clock } from '../time';

export type OwnerRole = 'BUSINESS_OWNER' | 'DATA_OWNER' | 'SECURITY_OWNER' | 'LEGAL_OWNER';
export const OWNER_ROLE_LABEL: Record<OwnerRole, string> = {
  BUSINESS_OWNER: 'Business Owner',
  DATA_OWNER: 'Data Owner',
  SECURITY_OWNER: 'Security Owner',
  LEGAL_OWNER: 'Legal Owner',
};
/**
 * R12.9 and R12.10 say "configured": the live values come from AppConfig (PGG_APPROVAL_TASK_EXPIRY_HOURS and
 * PGG_APPROVAL_VALIDITY_MINUTES, read once at startup). These are only the defaults, checked against server time (R31.13).
 */
export const APPROVAL_TASK_TTL_MS = DEFAULT_APPROVAL_TASK_EXPIRY_HOURS * 3600_000;
export const APPROVAL_VALIDITY_MS = DEFAULT_APPROVAL_VALIDITY_MINUTES * 60_000;
export const QUEUE_LIMIT = 50;

export interface Actor {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
}

/** The named Accountable Owner for this role and use case, who is active and still holds the role label (R12.4, R13.10). */
export async function isCurrentOwner(trx: Trx | Db, args: { useCaseId: string; role: OwnerRole; accountId: string }): Promise<boolean> {
  const r = await sql<{ ok: boolean }>`
    select true as ok
    from use_case_owners o join accounts a on a.id = o.account_id
    where o.use_case_id = ${args.useCaseId} and o.role = ${args.role} and o.account_id = ${args.accountId}
      and a.active and ${OWNER_ROLE_LABEL[args.role]} = any(a.roles)
  `.execute(trx);
  return r.rows.length > 0;
}

/** Creates the PENDING task in the intake transaction. A failure here rolls back the whole intake (R12.23). */
export async function createApprovalTask(
  trx: Trx,
  args: { requestId: string; useCaseId: string; role: OwnerRole; digest: Buffer; now: Date; ttlMs: number },
): Promise<{ taskId: string; expiresAt: Date }> {
  const taskId = uuidv7();
  const expiresAt = new Date(args.now.getTime() + args.ttlMs);
  await trx
    .insertInto('approval_tasks')
    .values({
      id: taskId, request_id: args.requestId, use_case_id: args.useCaseId, required_role: args.role,
      request_digest: args.digest, status: 'PENDING', invalidation_reason: null, expires_at: expiresAt, decided_by: null, decided_at: null,
      created_at: args.now,
    })
    .execute();
  return { taskId, expiresAt };
}

// ---------------------------------------------------------------------------------------------------------------------
// T_decide
// ---------------------------------------------------------------------------------------------------------------------
export interface DecideInput {
  actor: Actor;
  taskId: string;
  decision: 'APPROVE' | 'REJECT';
  requestDigestHex: string;
  hasComment: boolean;
}
export interface DecideDeps {
  db: Db;
  config: AppConfig;
  /** Test seam: server time. Absent in production, where PostgreSQL's now() is used. */
  clock?: Clock;
}
export type DecideResult = { httpStatus: number; body: Record<string, unknown>; retryAfter?: number };

const reject = (code: ReasonCode, httpStatus: number): DecideResult => ({
  httpStatus,
  body: { error: code, explanation: explain(code, {}, 'authorized') },
});

/**
 * Runs T_decide: shared L1, then the request row (L2, waiting within the bounded lock timeout), then the task row (design 3.5).
 * The checks follow the order written in R33.2, not the table in @pgg/core, which lists APPROVER_NOT_ELIGIBLE twice.
 * Rejected attempts record an Audit Event (R12.5, R12.13). If that record cannot be written, nothing changes and no success
 * is returned.
 */
export async function decideApproval(deps: DecideDeps, input: DecideInput): Promise<DecideResult> {
  try {
    return await withExecutionTx(deps.db, 'decide', (trx) => decideTx(trx, input, deps.config.approvalValidityMs, deps.clock));
  } catch (err) {
    if (err instanceof AuditWriteError) return { httpStatus: 503, body: { error: 'AUDIT_WRITE_FAILED', explanation: explain('AUDIT_WRITE_FAILED') } };
    const f = classifyDbError(err);
    if (f.transient && f.kind !== 'CONNECTION_LOST') {
      return { httpStatus: 503, retryAfter: 1, body: { error: 'busy', explanation: 'The decision could not be completed right now; nothing changed. Try again.' } };
    }
    if (f.kind === 'CONNECTION_LOST') {
      return { httpStatus: 504, body: { error: 'outcome_unconfirmed', explanation: 'The outcome could not be confirmed. Reload the queue before deciding again.' } };
    }
    throw err;
  }
}

async function decideTx(trx: Trx, input: DecideInput, validityMs: number, clock?: Clock): Promise<DecideResult> {
  const { actor } = input;
  const sys = await trx.selectFrom('system_state').select(['environment_generation', 'mode']).executeTakeFirst();
  if (!sys) throw new Error('the environment is not seeded');
  if (!admission(sys.mode, 'APPROVAL_DECISION').admitted) return reject('ENVIRONMENT_RESET_IN_PROGRESS', 503);

  const found = await trx.selectFrom('approval_tasks').select(['id', 'request_id']).where('id', '=', input.taskId).executeTakeFirst();
  if (!found) return { httpStatus: 404, body: { error: 'not_found' } };

  // L2: the request row, then the task row. A second concurrent decision waits here and then sees a non-PENDING task (R14.7).
  const request = await trx.selectFrom('action_requests').selectAll().where('id', '=', found.request_id).forUpdate().executeTakeFirstOrThrow();
  const task = await trx.selectFrom('approval_tasks').selectAll().where('id', '=', input.taskId).forUpdate().executeTakeFirstOrThrow();
  if (request.environment_generation !== sys.environment_generation) return reject('ENVIRONMENT_GENERATION_MISMATCH', 409);

  const now = await serverNow(trx, clock);
  const common = { requestId: request.id, correlationId: request.correlation_id, generation: sys.environment_generation };
  const refuse = async (code: ReasonCode, httpStatus: number): Promise<DecideResult> => {
    await insertAudit(trx, {
      ...common, actorId: actor.id, actorType: 'USER', action: 'APPROVAL_DECISION_REJECTED', resourceType: 'APPROVAL_TASK',
      resourceId: task.id, reasonCode: code, payload: { attempted_decision: input.decision, required_role: task.required_role },
    });
    return reject(code, httpStatus);
  };

  // 1. expiry, from server time, whether or not EXPIRED has been recorded yet (R31.13)
  const expired = task.status === 'EXPIRED' || (task.status === 'PENDING' && new Date(task.expires_at).getTime() <= now.getTime());
  if (expired) {
    if (task.status === 'PENDING') {
      await trx.updateTable('approval_tasks').set({ status: 'EXPIRED' }).where('id', '=', task.id).execute();
      if (request.status === 'AWAITING_APPROVAL') {
        await trx.updateTable('action_requests').set({ status: 'EXPIRED', previous_status: 'AWAITING_APPROVAL', primary_reason_code: 'APPROVAL_EXPIRED' }).where('id', '=', request.id).execute();
      }
      await insertAudit(trx, { ...common, actorId: 'system', actorType: 'SYSTEM', action: 'APPROVAL_TASK_EXPIRED', resourceType: 'APPROVAL_TASK', resourceId: task.id, reasonCode: 'APPROVAL_EXPIRED' });
    }
    return refuse('APPROVAL_EXPIRED', 409);
  }
  if (task.status === 'INVALIDATED') return refuse('APPROVAL_INVALIDATED', 409);
  if (task.status !== 'PENDING') return refuse('APPROVAL_TASK_NOT_PENDING', 409);
  if (request.status === 'BLOCKED_PENDING_REVIEW') return refuse('POLICY_APPLICABILITY_UNKNOWN', 409);
  if (request.status !== 'AWAITING_APPROVAL') return refuse('APPROVAL_TASK_NOT_PENDING', 409);

  // 2. the Requester can never approve their own request, before the role check (R33.2, R12.13)
  if (request.requester_account_id === actor.id) return refuse('REQUESTER_CANNOT_APPROVE', 403);
  // 3. the current Accountable Owner for this use case and role (R12.4)
  if (!(await isCurrentOwner(trx, { useCaseId: task.use_case_id, role: task.required_role, accountId: actor.id }))) {
    return refuse('APPROVER_NOT_ELIGIBLE', 403);
  }
  // 4. the digest the approver saw must be the one this task and request are bound to (R12.6, R12.21)
  const echoed = /^[0-9a-f]{64}$/.test(input.requestDigestHex) ? Buffer.from(input.requestDigestHex, 'hex') : Buffer.alloc(0);
  if (!digestsEqual(echoed, Buffer.from(task.request_digest)) || !digestsEqual(Buffer.from(task.request_digest), Buffer.from(request.request_digest))) {
    return refuse('APPROVAL_REQUEST_MISMATCH', 409);
  }
  // 5. every parameter must be displayable to the approver (R12.19)
  const material = request.material_params as { params: Record<string, string>; resource: string };
  const tool = await trx.selectFrom('tools').select('name').where('id', '=', request.resource_id).executeTakeFirst();
  if (input.decision === 'APPROVE' && !parametersVisible(operationParameters(tool?.name), material.params ?? {})) {
    return refuse('APPROVAL_PARAMETERS_NOT_VISIBLE', 409);
  }

  if (input.decision === 'REJECT') {
    await trx.updateTable('approval_tasks').set({ status: 'REJECTED', decided_by: actor.id, decided_at: now }).where('id', '=', task.id).execute();
    await trx.updateTable('action_requests').set({ status: 'DENIED', previous_status: 'AWAITING_APPROVAL', primary_reason_code: 'APPROVAL_NOT_GRANTED' }).where('id', '=', request.id).execute();
    await insertAudit(trx, {
      ...common, actorId: actor.id, actorType: 'USER', action: 'APPROVAL_DECIDED', resourceType: 'APPROVAL_TASK', resourceId: task.id,
      decision: 'DENY', reasonCode: 'APPROVAL_NOT_GRANTED', payload: { decision: 'REJECTED', approver_role: task.required_role, has_comment: input.hasComment },
    });
    return { httpStatus: 200, body: { task_id: task.id, request_id: request.id, decision: 'REJECTED', request_status: 'DENIED', primary_reason_code: 'APPROVAL_NOT_GRANTED' } };
  }

  const initial = await trx.selectFrom('decisions').select('applicable_rule_set').where('request_id', '=', request.id).where('kind', '=', 'INITIAL').executeTakeFirst();
  const pv = await sql<{ version: string }>`select version from policy_versions order by created_at desc, version desc limit 1`.execute(trx);
  const approvalId = uuidv7();
  const approvalExpires = new Date(now.getTime() + validityMs);
  await trx.updateTable('approval_tasks').set({ status: 'APPROVED', decided_by: actor.id, decided_at: now }).where('id', '=', task.id).execute();
  await trx
    .insertInto('approvals')
    .values({
      id: approvalId, task_id: task.id, request_id: request.id, request_digest: Buffer.from(task.request_digest), approver_account_id: actor.id,
      approver_role: task.required_role, policy_version: pv.rows[0]?.version ?? '(none)',
      applicable_rule_set: JSON.stringify(initial?.applicable_rule_set ?? []), has_comment: input.hasComment, status: 'APPROVED',
      invalidation_reason: null, expires_at: approvalExpires, consumed_at: null, created_at: now,
    })
    .execute();
  await trx.updateTable('action_requests').set({ status: 'AUTHORIZED', previous_status: 'AWAITING_APPROVAL' }).where('id', '=', request.id).execute();
  await insertAudit(trx, {
    ...common, actorId: actor.id, actorType: 'USER', action: 'APPROVAL_DECIDED', resourceType: 'APPROVAL_TASK', resourceId: task.id, decision: 'ALLOW',
    policyVersion: pv.rows[0]?.version, payload: { decision: 'APPROVED', approval_id: approvalId, approver_role: task.required_role, approval_expires_at: approvalExpires.toISOString(), has_comment: input.hasComment },
  });
  return {
    httpStatus: 200,
    body: { task_id: task.id, request_id: request.id, decision: 'APPROVED', request_status: 'AUTHORIZED', approval_expires_at: approvalExpires.toISOString() },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Queue (GET /api/v1/approval-tasks)
// ---------------------------------------------------------------------------------------------------------------------
export interface QueueTask {
  taskId: string;
  requestId: string;
  agent: string;
  action: string;
  resource: string;
  riskTier: string;
  requester: string;
  requestedAt: string;
  expiresAt: string;
  requiredRole: string;
  policyVersion: string | null;
  requestDigest: string;
  parameters: { field: string; value: string | null; classification: string }[];
  canDecide: boolean;
  reason: 'REQUESTER_CANNOT_APPROVE' | 'NO_ELIGIBLE_APPROVER' | null;
}

const RISK_ORDER = "case uc.risk_tier when 'CRITICAL' then 0 when 'HIGH' then 1 when 'MEDIUM' then 2 else 3 end";

/**
 * PENDING, unexpired tasks the caller may see right now: those they are the current named owner for, and their own requests
 * (shown without controls, R12.14). At most QUEUE_LIMIT rows, and only the fields the queue needs. Seeing a task here never
 * authorizes a decision: T_decide authorizes again.
 */
export async function listApprovalTasks(db: Db, actor: Actor, clock?: Clock): Promise<QueueTask[]> {
  const now = await serverNow(db, clock);
  const r = await sql<{
    task_id: string; request_id: string; required_role: OwnerRole; expires_at: Date; created_at: Date; request_digest: Buffer;
    agent_name: string; agent_version: string; tool_name: string | null; operation: string; resource_name: string | null; risk_tier: string;
    requester_name: string | null; requester_id: string | null; material_params: { params?: Record<string, string> };
    owner_account_id: string | null; policy_version: string | null;
  }>`
    select t.id as task_id, t.request_id, t.required_role, t.expires_at, t.created_at, t.request_digest,
           ag.name as agent_name, ag.version as agent_version, tl.name as tool_name, rq.operation,
           coalesce(tl.name, ds.name) as resource_name, uc.risk_tier,
           ra.display_name as requester_name, rq.requester_account_id as requester_id, rq.material_params,
           ow.account_id as owner_account_id,
           (select d.policy_version from decisions d where d.request_id = rq.id and d.kind = 'INITIAL') as policy_version
    from approval_tasks t
      join action_requests rq on rq.id = t.request_id
      join agents ag on ag.id = rq.agent_id
      join use_cases uc on uc.id = t.use_case_id
      left join tools tl on tl.id = rq.resource_id
      left join datasets ds on ds.id = rq.resource_id
      left join accounts ra on ra.id = rq.requester_account_id
      left join use_case_owners ow on ow.use_case_id = t.use_case_id and ow.role = t.required_role
    where t.status = 'PENDING' and t.expires_at > ${now} and rq.status = 'AWAITING_APPROVAL'
      and (
        rq.requester_account_id = ${actor.id}
        or (ow.account_id = ${actor.id} and exists (select 1 from accounts me where me.id = ${actor.id} and me.active
              and (case t.required_role when 'BUSINESS_OWNER' then 'Business Owner' when 'DATA_OWNER' then 'Data Owner'
                   when 'SECURITY_OWNER' then 'Security Owner' else 'Legal Owner' end) = any(me.roles)))
      )
    order by ${sql.raw(RISK_ORDER)}, t.created_at
    limit ${QUEUE_LIMIT}
  `.execute(db);

  return r.rows.map((x) => {
    const known = operationParameters(x.tool_name);
    const params = x.material_params?.params ?? {};
    const isRequester = x.requester_id === actor.id;
    const owner = x.owner_account_id === actor.id;
    const noEligible = x.owner_account_id !== null && x.owner_account_id === x.requester_id; // R12.15
    return {
      taskId: x.task_id,
      requestId: x.request_id,
      agent: `${x.agent_name} (v${x.agent_version})`,
      action: x.tool_name ? `${x.operation} via ${x.tool_name}` : x.operation,
      resource: x.resource_name ?? 'unknown',
      riskTier: x.risk_tier,
      requester: x.requester_name ?? 'unknown',
      requestedAt: new Date(x.created_at).toISOString(),
      expiresAt: new Date(x.expires_at).toISOString(),
      requiredRole: OWNER_ROLE_LABEL[x.required_role],
      policyVersion: x.policy_version,
      requestDigest: Buffer.from(x.request_digest).toString('hex'),
      // Redaction (R17): only known PUBLIC or INTERNAL parameters show their value; anything else shows its classification.
      parameters: Object.entries(params).map(([field, value]) => {
        const cls = known?.[field];
        return cls ? { field, value, classification: cls } : { field, value: null, classification: 'NOT_DISPLAYABLE' };
      }),
      canDecide: owner && !isRequester && !noEligible,
      reason: isRequester ? 'REQUESTER_CANNOT_APPROVE' : noEligible ? 'NO_ELIGIBLE_APPROVER' : null,
    } satisfies QueueTask;
  });
}
