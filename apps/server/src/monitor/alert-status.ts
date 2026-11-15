import { explain } from '@pgg/core';
import { admittedNow } from '../admission';
import { SETTABLE_ALERT_STATUSES, isClosedAlert } from '@pgg/core';
import type { Actor } from '../approvals/approvals';
import { AuditWriteError, bestEffortAudit, insertAudit } from '../audit/audit';
import { classifyDbError } from '../db/errors';
import type { Db } from '../db/pool';
import { isL1AcquisitionTimeout } from '../db/tx';
import { serverNow, type Clock } from '../time';
import { withViewWrite } from '../views/tx';
// Alert status changes (R18.12, R18.13). A Reviewer or an Administrator sets ACKNOWLEDGED, INVESTIGATING, RESOLVED or FALSE_POSITIVE. The original Alert evidence is never touched
// (the database refuses it), and each change is a new Audit Event written in the same transaction. A closed Alert is final. Nothing here, or anywhere in monitoring, changes a
// Permission, Policy, Agent, Use Case, Suspension or Approval (R18.14): this route only records what a human decided about the Alert.
export const ALERT_STATUS_ROLES = ['Reviewer', 'Administrator'] as const;
export interface AlertStatusResult {
  status: number;
  body: Record<string, unknown>;
}
class Refusal extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail: Record<string, unknown> = {}) {
    super(code);
  }
}
export async function changeAlertStatus(deps: { db: Db; clock?: Clock }, actor: Actor, alertId: string, to: string, reason?: string): Promise<AlertStatusResult> {
  if (!(SETTABLE_ALERT_STATUSES as readonly string[]).includes(to)) return { status: 400, body: { error: 'validation_error', details: [{ field: 'status', message: `one of ${SETTABLE_ALERT_STATUSES.join(', ')}` }] } };
  const reject = async (code: string) => {
    // R27.10 pattern: a refused attempt is recorded, best effort, outside the rolled-back transaction.
    await bestEffortAudit(deps.db, { actorId: actor.id, actorType: 'USER', action: 'ALERT_STATUS_REJECTED', resourceType: 'ALERT', resourceId: alertId, reasonCode: null, payload: { rejection: code } });
  };
  try {
    return await withViewWrite(deps.db, 'alert_status', async (trx) => {
      // MAINTENANCE refuses every state-changing human API, this one included (R29.10). Read after the shared governance lock, like every other check.
      if (!(await admittedNow(trx, 'ALERT_STATUS_CHANGE'))) throw new Refusal(503, 'ENVIRONMENT_RESET_IN_PROGRESS', { explanation: explain('ENVIRONMENT_RESET_IN_PROGRESS') });
      // Authorization is read again here, inside the transaction, never taken from the session snapshot.
      const who = await trx.selectFrom('accounts').select(['roles', 'active']).where('id', '=', actor.id).executeTakeFirst();
      if (!who || !who.active || !who.roles.some((r) => (ALERT_STATUS_ROLES as readonly string[]).includes(r))) throw new Refusal(403, 'ALERT_STATUS_NOT_AUTHORIZED', { explanation: 'Only a Reviewer or an Administrator can set an Alert status.' });
      const a = await trx.selectFrom('alerts').select(['id', 'status']).where('id', '=', alertId).forUpdate().executeTakeFirst();
      if (!a) throw new Refusal(404, 'not_found');
      if (isClosedAlert(a.status)) throw new Refusal(409, 'ALERT_CLOSED', { explanation: 'A resolved or false-positive Alert is final. If the condition matches again, the monitor opens a new Alert.' });
      if (a.status === to) throw new Refusal(409, 'ALERT_STATUS_UNCHANGED', { explanation: `The Alert is already ${to}.` });
      const now = await serverNow(trx, deps.clock);
      await trx.updateTable('alerts').set({ status: to as 'ACKNOWLEDGED', status_changed_by: actor.id, status_changed_at: now }).where('id', '=', a.id).execute();
      await insertAudit(trx, {
        actorId: actor.id, actorType: 'USER', action: 'ALERT_STATUS_CHANGED', resourceType: 'ALERT', resourceId: a.id,
        payload: { alert_id: a.id, from: a.status, to, ...(reason?.trim() ? { reason: reason.trim().slice(0, 500) } : {}) },
      });
      return { status: 200, body: { alert_id: a.id, status: to, previous_status: a.status, changed_at: now.toISOString() } };
    });
  } catch (err) {
    if (err instanceof Refusal) {
      if (err.status === 403) await reject(err.code);
      return { status: err.status, body: { error: err.code, ...err.detail } };
    }
    if (err instanceof AuditWriteError) return { status: 503, body: { error: 'AUDIT_WRITE_FAILED', explanation: 'The change could not be recorded, so it was not made. Nothing changed. Try again.' } };
    if (isL1AcquisitionTimeout(err) || classifyDbError(err).transient) return { status: 503, body: { error: 'GOVERNANCE_BUSY', explanation: 'The change could not be completed right now and nothing was changed. Try again.' } };
    throw err;
  }
}
