import { digestsEqual, sha256Hex, stableStringify, uuidv7 } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import { serverNow } from '../time';
import { GovernanceError, hasRole, runGovernance, type GovDeps, type GovResult } from './common';
import { recordConfigVersion } from './config-state';

/** Design 4.7: a risk-tier downgrade proposal stays open for 24 hours. A fixed MVP default; not configuration. */
export const PROPOSAL_TTL_MS = 24 * 3_600_000;

/**
 * The digest a Reviewer approves: SHA-256 over the canonical proposed use-case record AND the base revision it was proposed against.
 * Recomputed from the stored record at decision time, so a changed stored value cannot go unnoticed.
 */
export function proposalDigestHex(record: unknown, baseRevision: number): string {
  return sha256Hex(stableStringify({ proposed_use_case: record, base_revision: baseRevision }));
}

/** Creates the proposal inside the caller's exclusive-L1 transaction. The tier is NOT changed (R7.6, R7.7). */
export async function createDowngradeProposal(
  trx: Trx,
  who: Actor,
  args: { current: { id: string; version: number; risk_tier: string }; desired: Record<string, any>; reason: string; now: Date },
): Promise<{ id: string; digestHex: string; baseRevision: number; expiresAt: Date }> {
  const open = await trx.selectFrom('risk_tier_proposals').select('id').where('use_case_id', '=', args.current.id).where('status', '=', 'PENDING').executeTakeFirst();
  if (open) throw new GovernanceError(409, 'PROPOSAL_ALREADY_PENDING', { risk_tier_proposal_id: open.id, explanation: 'A downgrade proposal for this use case is already waiting for a Reviewer.' });
  const record = { ...args.desired, version: args.current.version };
  const digestHex = proposalDigestHex(record, args.current.version);
  const id = uuidv7();
  const expiresAt = new Date(args.now.getTime() + PROPOSAL_TTL_MS);
  await trx.insertInto('risk_tier_proposals').values({
    id, use_case_id: args.current.id, from_tier: 'CRITICAL', to_tier: args.desired.risk_tier, reason: args.reason, base_revision: args.current.version,
    proposed_record: JSON.stringify(record), proposed_change_digest: Buffer.from(digestHex, 'hex'), proposed_by_account: who.id, created_at: args.now, expires_at: expiresAt,
    decided_by_account: null, decided_at: null,
  }).execute();
  await insertAudit(trx, {
    actorId: who.id, actorType: 'USER', action: 'RISK_TIER_PROPOSAL_CREATED', resourceType: 'USE_CASE', resourceId: args.current.id,
    payload: { risk_tier_proposal_id: id, from_tier: 'CRITICAL', to_tier: args.desired.risk_tier, reason: args.reason, base_revision: args.current.version, proposed_change_digest: digestHex, expires_at: expiresAt.toISOString() },
  });
  return { id, digestHex, baseRevision: args.current.version, expiresAt };
}

const STATUS_FOR: Record<string, string> = { EXPIRED: 'PROPOSAL_EXPIRED', STALE: 'PROPOSAL_STALE', REJECTED: 'PROPOSAL_NOT_PENDING', APPROVED_APPLIED: 'PROPOSAL_NOT_PENDING' };

/**
 * The Reviewer's decision (design 4.7). One exclusive-L1 transaction rechecks, in this order: the proposal is PENDING and unexpired;
 * the decider currently holds the Reviewer role and is not the proposer (by ACCOUNT); the echoed digest equals the stored one; the digest
 * recomputed from the stored record equals it too; the use case is still at the base revision. Only then is the tier changed. A moved base
 * revision and an expired proposal are PERSISTED as STALE and EXPIRED (a committed outcome), everything else changes nothing.
 */
export function decideProposal(deps: GovDeps, actor: Actor, id: string, decision: 'APPROVE' | 'REJECT', digestHex: string): Promise<GovResult> {
  return runGovernance(deps, actor, { resourceType: 'RISK_TIER_PROPOSAL', resourceId: id }, async (trx, who) => {
    const reject = (status: number, code: string, detail: Record<string, unknown> = {}) =>
      new GovernanceError(status, code, detail, { action: 'RISK_TIER_DECISION_REJECTED', resourceType: 'RISK_TIER_PROPOSAL', resourceId: id, payload: { decision } });
    const p = await trx.selectFrom('risk_tier_proposals').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!p) throw new GovernanceError(404, 'not_found');
    const now = await serverNow(trx, deps.clock);
    if (p.status !== 'PENDING') throw reject(409, STATUS_FOR[p.status] ?? 'PROPOSAL_NOT_PENDING', { explanation: `This proposal is already ${p.status}.` });
    if (new Date(p.expires_at).getTime() <= now.getTime()) {
      await trx.updateTable('risk_tier_proposals').set({ status: 'EXPIRED' }).where('id', '=', id).execute();
      await insertAudit(trx, { actorId: 'system', actorType: 'SYSTEM', action: 'RISK_TIER_PROPOSAL_EXPIRED', resourceType: 'USE_CASE', resourceId: p.use_case_id, payload: { risk_tier_proposal_id: id } });
      return { status: 409, body: { error: 'PROPOSAL_EXPIRED', explanation: 'This proposal expired. The tier is unchanged. A new proposal is needed.' } };
    }
    if (!hasRole(who, 'Reviewer')) throw reject(403, 'APPROVER_NOT_ELIGIBLE', { explanation: 'Only a Reviewer can decide a risk-tier downgrade.' });
    if (who.id === p.proposed_by_account) throw reject(403, 'APPROVER_NOT_ELIGIBLE', { explanation: 'The person who proposed a downgrade cannot approve it.' });
    const stored = Buffer.from(p.proposed_change_digest);
    if (!digestsEqual(Buffer.from(digestHex, 'hex'), stored)) throw reject(409, 'PROPOSAL_DIGEST_MISMATCH', { explanation: 'The digest you approved is not this proposal\'s digest. Nothing changed.' });
    if (!digestsEqual(Buffer.from(proposalDigestHex(p.proposed_record, p.base_revision), 'hex'), stored)) throw reject(409, 'PROPOSAL_TAMPERED', { explanation: 'The stored proposal no longer matches its digest. Nothing changed.' });
    const uc = await trx.selectFrom('use_cases').selectAll().where('id', '=', p.use_case_id).executeTakeFirstOrThrow();
    if (uc.version !== p.base_revision) {
      await trx.updateTable('risk_tier_proposals').set({ status: 'STALE', decided_by_account: who.id, decided_at: now }).where('id', '=', id).execute();
      await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'RISK_TIER_PROPOSAL_STALE', resourceType: 'USE_CASE', resourceId: p.use_case_id, payload: { risk_tier_proposal_id: id, base_revision: p.base_revision, current_revision: uc.version } });
      return { status: 409, body: { error: 'PROPOSAL_STALE', explanation: 'The use case changed after this proposal was made, so it cannot be approved. The tier is unchanged. A new proposal is needed.' } };
    }
    if (decision === 'REJECT') {
      await trx.updateTable('risk_tier_proposals').set({ status: 'REJECTED', decided_by_account: who.id, decided_at: now }).where('id', '=', id).execute();
      await insertAudit(trx, { actorId: who.id, actorType: 'USER', action: 'RISK_TIER_PROPOSAL_REJECTED', resourceType: 'USE_CASE', resourceId: p.use_case_id, payload: { risk_tier_proposal_id: id } });
      return { status: 200, body: { risk_tier_proposal_id: id, status: 'REJECTED', risk_tier: uc.risk_tier } };
    }
    // Approve and apply. The tier is the ONLY thing applied: the rest of the proposed record was already part of the stored use case.
    await trx.updateTable('use_cases').set({ risk_tier: p.to_tier, version: uc.version + 1 }).where('id', '=', uc.id).execute();
    await trx.updateTable('risk_tier_proposals').set({ status: 'APPROVED_APPLIED', decided_by_account: who.id, decided_at: now }).where('id', '=', id).execute();
    await insertAudit(trx, {
      actorId: who.id, actorType: 'USER', action: 'RISK_TIER_CHANGED', resourceType: 'USE_CASE', resourceId: uc.id,
      payload: { risk_tier_proposal_id: id, previous_tier: uc.risk_tier, new_tier: p.to_tier, proposed_by: p.proposed_by_account, reason: p.reason, version_before: uc.version, version_after: uc.version + 1, proposed_change_digest: digestHex },
    });
    // No Rule Applicability effect: the evaluator does not consult the risk tier (design 4.5.1). Nothing is invalidated.
    const configVersion = await recordConfigVersion(trx, who);
    return { status: 200, body: { risk_tier_proposal_id: id, status: 'APPROVED_APPLIED', risk_tier: p.to_tier, use_case_version: uc.version + 1, config_version: configVersion } };
  });
}
