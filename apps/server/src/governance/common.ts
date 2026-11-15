import { admission } from '@pgg/core';
import { explain } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { AuditWriteError, bestEffortAudit } from '../audit/audit';
import type { AppConfig } from '../config/env';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import { isL1AcquisitionTimeout, withExecutionTx, withGovernanceTx, type Trx } from '../db/tx';
import type { Clock } from '../time';

export interface GovDeps {
  db: Db;
  config: AppConfig;
  /** Test seam (server time), as elsewhere. Absent in production. */
  clock?: Clock;
}
export interface GovResult {
  status: number;
  body: Record<string, unknown>;
  retryAfter?: number;
}

/** A definite rejection decided inside a governance transaction. The transaction rolls back, so nothing changed. */
export class GovernanceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: Record<string, unknown> = {},
    /** When set, the rejection is recorded as a best-effort Audit Event after the rollback (R27.10, R15.13). */
    readonly audit?: { action: string; resourceType: string; resourceId: string; payload?: Record<string, unknown> },
  ) {
    super(code);
    this.name = 'GovernanceError';
  }
}

export const hasRole = (a: { roles: string[] }, role: string): boolean => a.roles.includes(role);

/** Re-reads the account inside the transaction, after L1: authorization is never taken from a cached session snapshot. */
export async function freshActor(trx: Trx, actor: Actor): Promise<Actor> {
  const row = await trx.selectFrom('accounts').select(['id', 'username', 'display_name', 'roles', 'active']).where('id', '=', actor.id).executeTakeFirst();
  if (!row || !row.active) throw new GovernanceError(403, 'GOVERNANCE_NOT_AUTHORIZED', { explanation: 'This account is not active.' });
  return { id: row.id, username: row.username, displayName: row.display_name, roles: row.roles };
}

/**
 * Runs one governance mutation (T_govern). Exclusive L1 is taken by `withGovernanceTx` as its first statement; the maintenance check
 * and the fresh authorization read come after it. Every failure maps to a stable response, and every one of them leaves state unchanged.
 */
export async function runGovernance(
  deps: GovDeps,
  actor: Actor,
  rejectionTarget: { resourceType: string; resourceId: string },
  fn: (trx: Trx, who: Actor) => Promise<GovResult>,
): Promise<GovResult> {
  try {
    return await withGovernanceTx(deps.db, async (trx) => {
      const sys = await trx.selectFrom('system_state').select(['mode']).executeTakeFirst();
      if (!sys) throw new Error('the environment is not seeded');
      if (!admission(sys.mode, 'GOVERNANCE_MUTATION').admitted) throw new GovernanceError(503, 'ENVIRONMENT_RESET_IN_PROGRESS', { explanation: explain('ENVIRONMENT_RESET_IN_PROGRESS') });
      const who = await freshActor(trx, actor);
      return fn(trx, who);
    });
  } catch (err) {
    return await mapGovernanceFailure(deps, actor, rejectionTarget, err);
  }
}

/** Same as `runGovernance`, for the few governance-adjacent writes that take SHARED L1 (Suspension Requests: no enforcement effect). */
export async function runSharedGovernance(
  deps: GovDeps,
  actor: Actor,
  rejectionTarget: { resourceType: string; resourceId: string },
  fn: (trx: Trx, who: Actor) => Promise<GovResult>,
): Promise<GovResult> {
  try {
    return await withExecutionTx(deps.db, 'suspension_request', async (trx) => {
      const sys = await trx.selectFrom('system_state').select(['mode']).executeTakeFirst();
      if (!sys) throw new Error('the environment is not seeded');
      if (!admission(sys.mode, 'GOVERNANCE_MUTATION').admitted) throw new GovernanceError(503, 'ENVIRONMENT_RESET_IN_PROGRESS', { explanation: explain('ENVIRONMENT_RESET_IN_PROGRESS') });
      return fn(trx, await freshActor(trx, actor));
    });
  } catch (err) {
    return await mapGovernanceFailure(deps, actor, rejectionTarget, err);
  }
}

export async function mapGovernanceFailure(deps: GovDeps, actor: Actor, target: { resourceType: string; resourceId: string }, err: unknown): Promise<GovResult> {
  if (err instanceof GovernanceError) {
    if (err.audit) {
      await bestEffortAudit(deps.db, {
        actorId: actor.id, actorType: 'USER', action: err.audit.action, resourceType: err.audit.resourceType, resourceId: err.audit.resourceId,
        reasonCode: err.code, payload: { ...(err.audit.payload ?? {}), rejection: err.code },
      });
    }
    return { status: err.status, body: { error: err.code, ...err.detail } };
  }
  if (err instanceof AuditWriteError) {
    return { status: 503, body: { error: 'AUDIT_WRITE_FAILED', explanation: 'The governance change could not be recorded, so it was not made. Nothing changed. Try again.' } };
  }
  if (isL1AcquisitionTimeout(err)) {
    return {
      status: 503, retryAfter: 1,
      body: {
        error: 'GOVERNANCE_LOCK_TIMEOUT',
        explanation: 'The governance lock was not available in time, so the change was NOT made and nothing was changed. No part of it was applied. Wait a moment and submit it again.',
      },
    };
  }
  const f = classifyDbError(err);
  if (f.kind === 'CONNECTION_LOST') {
    return { status: 504, body: { error: 'outcome_unconfirmed', explanation: 'The outcome could not be confirmed. Reload the governance view before submitting again.' } };
  }
  if (f.transient) {
    return { status: 503, retryAfter: 1, body: { error: 'GOVERNANCE_BUSY', explanation: 'The change could not be completed right now and nothing was changed. Try again.' } };
  }
  throw err;
}
