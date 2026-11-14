import type { Selectable } from 'kysely';
import type { Actor } from '../approvals/approvals';
import { insertAudit } from '../audit/audit';
import type { Trx } from '../db/tx';
import type { Database } from '../db/types';
import type { Clock } from '../time';
import { closeInScope, scopeOf, type CloseResult } from './closure';
import { GovernanceError } from './common';

export type Lifecycle = 'DRAFT' | 'ACTIVE' | 'SUSPENDED' | 'RETIRED';
/**
 * Lifecycle transitions that configuration apply may make (R27.19, R27.20). An agent enters or leaves SUSPENDED only through the
 * suspension and resume endpoints (they record who and why); DRAFT, SUSPENDED and RETIRED keep their distinct meanings (R27.20).
 */
export const AGENT_TRANSITIONS: Record<Lifecycle, Lifecycle[]> = { ACTIVE: ['DRAFT', 'RETIRED'], DRAFT: ['ACTIVE', 'RETIRED'], SUSPENDED: ['RETIRED'], RETIRED: [] };
export const USE_CASE_TRANSITIONS: Record<Lifecycle, Lifecycle[]> = {
  ACTIVE: ['DRAFT', 'SUSPENDED', 'RETIRED'],
  DRAFT: ['ACTIVE', 'RETIRED'],
  SUSPENDED: ['ACTIVE', 'DRAFT', 'RETIRED'],
  RETIRED: [],
};

type UseCaseRow = Selectable<Database['use_cases']>;
type AgentRow = Selectable<Database['agents']>;

const invalid = (entity: string, from: string, to: string) =>
  new GovernanceError(409, 'INVALID_LIFECYCLE_TRANSITION', { explanation: `A ${entity} cannot move from ${from} to ${to} this way.`, from, to });

/**
 * Agent leaves or enters a lifecycle state through configuration apply. Leaving ACTIVE closes every open request of the agent with
 * AGENT_NOT_ACTIVE in the same transaction (R27.19). Requires exclusive L1.
 */
export async function applyAgentLifecycle(trx: Trx, who: Actor, agent: AgentRow, to: Lifecycle, reason: string, clock?: Clock): Promise<CloseResult | null> {
  if (agent.status === to) return null;
  if (!AGENT_TRANSITIONS[agent.status].includes(to)) throw invalid('agent', agent.status, to);
  await trx.updateTable('agents').set({ status: to }).where('id', '=', agent.id).execute();
  const closed = agent.status === 'ACTIVE' ? await closeInScope(trx, scopeOf.agent(agent.id), { code: 'AGENT_NOT_ACTIVE', invalidation: 'LIFECYCLE', cause: { lifecycle: `${agent.status}->${to}` } }, who, clock) : null;
  await insertAudit(trx, {
    actorId: who.id, actorType: 'USER', action: 'AGENT_LIFECYCLE_CHANGED', resourceType: 'AGENT', resourceId: agent.id,
    payload: { previous_status: agent.status, new_status: to, reason, denied: closed?.denied.length ?? 0, expired: closed?.expired.length ?? 0 },
  });
  return closed;
}

/**
 * Use case leaves or enters a lifecycle state. The version increments (R5.6). Leaving ACTIVE closes every open request of every
 * agent of the use case with USE_CASE_NOT_ACTIVE (R27.19). Requires exclusive L1.
 */
export async function applyUseCaseLifecycle(trx: Trx, who: Actor, uc: UseCaseRow, to: Lifecycle, reason: string, clock?: Clock): Promise<CloseResult | null> {
  if (uc.status === to) return null;
  if (!USE_CASE_TRANSITIONS[uc.status].includes(to)) throw invalid('use case', uc.status, to);
  await trx.updateTable('use_cases').set({ status: to, version: uc.version + 1 }).where('id', '=', uc.id).execute();
  const closed = uc.status === 'ACTIVE' ? await closeInScope(trx, scopeOf.useCase(uc.id), { code: 'USE_CASE_NOT_ACTIVE', invalidation: 'LIFECYCLE', cause: { lifecycle: `${uc.status}->${to}` } }, who, clock) : null;
  await insertAudit(trx, {
    actorId: who.id, actorType: 'USER', action: 'USE_CASE_LIFECYCLE_CHANGED', resourceType: 'USE_CASE', resourceId: uc.id,
    payload: { previous_status: uc.status, new_status: to, reason, version_before: uc.version, version_after: uc.version + 1, denied: closed?.denied.length ?? 0, expired: closed?.expired.length ?? 0 },
  });
  return closed;
}
