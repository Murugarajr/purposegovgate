import {
  combineApplicability,
  isDocumentationOnly,
  permissionApplicability,
  ruleApplicability,
  uuidv7,
  type Applicability,
  type PermissionVersion,
  type RuleVersion,
} from '@pgg/core';
import { sql } from 'kysely';
import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import { serverNow, type Clock } from '../time';
import { closeLocked, lockOpenRequests } from './closure';
import { recordApplicabilityDecision, type ApplicabilityFinding } from './decisions';
import { expireIfDue } from './expiry';

/** One governance change that Rule Applicability must be evaluated for (R30.3 to R30.6). */
export type PolicyChange =
  | { kind: 'RULE'; id: string; old: RuleVersion | null; new: RuleVersion | null }
  | { kind: 'PERMISSION'; id: string; agentId: string; old: PermissionVersion | null; new: PermissionVersion | null };

export interface PolicyChangeResult {
  denied: string[];
  newlyBlocked: string[];
  stillBlocked: string[];
  expired: string[];
  unrelated: number;
}

/** A documentation-only rule edit is not an Applicable Policy Change and is excluded before any request is looked at (R30.7). */
export const needsEvaluation = (c: PolicyChange): boolean => !(c.kind === 'RULE' && c.old && c.new && isDocumentationOnly(c.old, c.new));

const evaluate = (c: PolicyChange, ctx: { scopeValues: unknown; applicableRuleSet: unknown }) =>
  c.kind === 'RULE' ? ruleApplicability(c.old, c.new, ctx) : permissionApplicability(c.old, c.new, ctx);

/**
 * Evaluates every change against every open request that could be affected, inside the caller's exclusive-L1 transaction, and acts:
 *  - APPLICABLE (R30.13, R12.16): task and approval INVALIDATED, request DENIED APPROVAL_POLICY_CHANGED, with a Decision and audit events.
 *  - UNDETERMINED (R30.8): request set BLOCKED_PENDING_REVIEW (previous status kept), one durable cause per undetermined change.
 *  - UNRELATED (R30.17): nothing.
 * A request whose period already ended is recorded EXPIRED instead (the expiry came first). Open requests are locked in ascending ID order.
 * This function reads the stored request context only; it performs no network call, and a database error propagates (it is never turned
 * into UNDETERMINED or into a denial).
 */
export async function applyPolicyChanges(
  trx: Trx,
  who: Actor,
  allChanges: PolicyChange[],
  meta: { configVersion: number | null; reason: string },
  clock?: Clock,
): Promise<PolicyChangeResult> {
  const out: PolicyChangeResult = { denied: [], newlyBlocked: [], stillBlocked: [], expired: [], unrelated: 0 };
  const changes = allChanges.filter(needsEvaluation);
  if (!changes.length) return out;
  const agentOnly = changes.every((c) => c.kind === 'PERMISSION');
  const scope = agentOnly ? sql`r.agent_id = any(${[...new Set(changes.map((c) => (c as { agentId: string }).agentId))]}::uuid[])` : sql`true`;
  const locked = await lockOpenRequests(trx, scope);
  if (!locked.requests.length) return out;
  const ids = locked.requests.map((r) => r.id);
  const initial = new Map(
    (await sql<{ request_id: string; applicable_rule_set: unknown }>`select request_id, applicable_rule_set from decisions where request_id = any(${ids}::uuid[]) and kind = 'INITIAL'`.execute(trx)).rows.map((d) => [d.request_id, d.applicable_rule_set]),
  );
  const now = await serverNow(trx, clock);
  for (const r of locked.requests) {
    const t = locked.tasks.get(r.id);
    const a = locked.approvals.get(r.id);
    if (await expireIfDue(trx, r, t, a, now)) {
      out.expired.push(r.id);
      continue;
    }
    const ruleSet = a?.applicable_rule_set ?? initial.get(r.id);
    const ctx = { scopeValues: r.scope_values, applicableRuleSet: ruleSet };
    const results = changes.map((c) => ({ c, res: evaluate(c, ctx) }));
    const combined: Applicability = combineApplicability(results.map((x) => x.res.result));
    if (combined === 'UNRELATED') {
      out.unrelated += 1;
      continue;
    }
    if (combined === 'APPLICABLE') {
      const hits = results.filter((x) => x.res.result === 'APPLICABLE');
      const findings: ApplicabilityFinding[] = hits.map((x) => ({ code: 'APPLICABLE_CHANGE', config_version: meta.configVersion, kind: x.c.kind, entity_id: x.c.id, reasons: x.res.reasons }));
      await recordApplicabilityDecision(trx, r, { decision: 'DENY', primaryCode: 'APPROVAL_POLICY_CHANGED', findings, applicableRuleSet: ruleSet });
      const closed = await closeLocked(
        trx,
        { requests: [r], tasks: new Map(t ? [[r.id, t]] : []), approvals: new Map(a ? [[r.id, a]] : []) },
        { code: 'APPROVAL_POLICY_CHANGED', invalidation: 'APPLICABLE_POLICY_CHANGE', cause: { config_version: meta.configVersion, changes: hits.map((x) => `${x.c.kind}:${x.c.id}`) } },
        who,
        clock,
      );
      out.denied.push(...closed.denied);
      out.expired.push(...closed.expired);
      continue;
    }
    // UNDETERMINED: BLOCKED_PENDING_REVIEW, never executed, never silently denied, never released by a person (R30.8, R30.9).
    const undetermined = results.filter((x) => x.res.result === 'UNDETERMINED');
    const findings: ApplicabilityFinding[] = undetermined.map((x) => ({
      code: 'APPLICABILITY_BLOCK', cause_id: uuidv7(), config_version: meta.configVersion, kind: x.c.kind, entity_id: x.c.id, reasons: x.res.reasons,
      old: x.c.old, new: x.c.new,
    }));
    await recordApplicabilityDecision(trx, r, { decision: 'UNKNOWN_OR_INCOMPLETE', primaryCode: 'POLICY_APPLICABILITY_UNKNOWN', findings, applicableRuleSet: ruleSet });
    const wasBlocked = r.status === 'BLOCKED_PENDING_REVIEW';
    if (!wasBlocked) {
      const u = await trx
        .updateTable('action_requests')
        .set({ status: 'BLOCKED_PENDING_REVIEW', previous_status: r.status, primary_reason_code: 'POLICY_APPLICABILITY_UNKNOWN' })
        .where('id', '=', r.id)
        .where('status', '=', r.status)
        .executeTakeFirst();
      if (Number(u.numUpdatedRows) !== 1) throw new Error('request changed while locked');
    }
    await insertAudit(trx, {
      requestId: r.id, correlationId: r.correlation_id, generation: r.environment_generation, actorId: who.id, actorType: 'USER',
      action: wasBlocked ? 'BLOCK_CAUSE_ADDED' : 'REQUEST_BLOCKED_PENDING_REVIEW', resourceType: 'ACTION_REQUEST', resourceId: r.id,
      reasonCode: 'POLICY_APPLICABILITY_UNKNOWN',
      payload: { previous_status: wasBlocked ? r.previous_status : r.status, cause_ids: findings.map((f) => (f.code === 'APPLICABILITY_BLOCK' ? f.cause_id : null)), changes: undetermined.map((x) => `${x.c.kind}:${x.c.id}`), reasons: undetermined.flatMap((x) => x.res.reasons) },
    });
    (wasBlocked ? out.stillBlocked : out.newlyBlocked).push(r.id);
  }
  return out;
}
