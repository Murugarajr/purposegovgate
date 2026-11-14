import { uuidv7 } from '@pgg/core';
import { sql } from 'kysely';
import type { Trx } from '../db/tx';
import type { RequestRow } from './expiry';

/** One applicability finding written into a REEVAL_APPLICABILITY Decision (design 4.5.1). Immutable once stored. */
export type ApplicabilityFinding =
  | {
      /** An unresolved cause. It stays outstanding until a later APPLICABILITY_CLEARED Decision, whatever other changes follow. */
      code: 'APPLICABILITY_BLOCK';
      cause_id: string;
      config_version: number | null;
      kind: 'RULE' | 'PERMISSION';
      entity_id: string;
      reasons: string[];
      /** Immutable snapshots of the previous and new records, enough to re-evaluate without any other source. */
      old: unknown;
      new: unknown;
    }
  | { code: 'APPLICABLE_CHANGE'; config_version: number | null; kind: 'RULE' | 'PERMISSION'; entity_id: string; reasons: string[] }
  | { code: 'APPLICABILITY_RECHECK'; cause_id: string; result: 'APPLICABLE' | 'UNRELATED' | 'UNDETERMINED'; reasons: string[] }
  | { code: 'APPLICABILITY_CLEARED'; cleared_cause_ids: string[] }
  | { code: 'EXPIRED_BEFORE_REEVALUATION' | 'APPROVAL_NO_LONGER_ACTIVE' | 'REVIEWER_INVALIDATED'; detail?: Record<string, unknown> };

export async function currentPolicyVersion(trx: Trx): Promise<string> {
  const r = await sql<{ version: string }>`select version from policy_versions order by created_at desc, version desc limit 1`.execute(trx);
  return r.rows[0]?.version ?? '(none)';
}

/**
 * Writes one REEVAL_APPLICABILITY Decision for a request, with the Rule Scope values the evaluation used (R30.11). Ordered by
 * `clock_timestamp()` then ID, so causes recorded in separate serialized transactions keep their order.
 */
export async function recordApplicabilityDecision(
  trx: Trx,
  r: Pick<RequestRow, 'id' | 'scope_values'>,
  d: { decision: 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL' | 'UNKNOWN_OR_INCOMPLETE'; primaryCode: string | null; findings: ApplicabilityFinding[]; applicableRuleSet: unknown; decidedBy?: 'POLICY_ENGINE' | 'HUMAN' },
): Promise<string> {
  const id = uuidv7();
  await trx
    .insertInto('decisions')
    .values({
      id, request_id: r.id, kind: 'REEVAL_APPLICABILITY', decision: d.decision, primary_code: d.primaryCode,
      findings: JSON.stringify(d.findings), applicable_rule_set: JSON.stringify(d.applicableRuleSet ?? []),
      rule_scope_values: r.scope_values === null || r.scope_values === undefined ? null : JSON.stringify(r.scope_values),
      policy_version: await currentPolicyVersion(trx), decided_by: d.decidedBy ?? 'POLICY_ENGINE',
      created_at: sql<Date>`clock_timestamp()`,
    })
    .execute();
  return id;
}

export type BlockCause = Extract<ApplicabilityFinding, { code: 'APPLICABILITY_BLOCK' }>;

/**
 * Every cause that is still outstanding for a request: all APPLICABILITY_BLOCK findings recorded after the most recent
 * APPLICABILITY_CLEARED Decision (or since the start, if there was none). Reads the request's own Decisions, so no other table
 * is needed (D4). Call it while holding the request row lock.
 */
export async function outstandingCauses(trx: Trx, requestId: string): Promise<BlockCause[]> {
  const rows = await trx
    .selectFrom('decisions')
    .select(['findings'])
    .where('request_id', '=', requestId)
    .where('kind', '=', 'REEVAL_APPLICABILITY')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  let causes: BlockCause[] = [];
  for (const row of rows) {
    const findings = (row.findings ?? []) as ApplicabilityFinding[];
    if (findings.some((f) => f.code === 'APPLICABILITY_CLEARED')) causes = [];
    for (const f of findings) if (f.code === 'APPLICABILITY_BLOCK') causes.push(f);
  }
  return causes;
}
