import type { ReasonCode } from './reason-codes';

/** R33.1: intake. 'MATCHING_RETRY_RESOLUTION' marks the non-code step "response for a matching retry" (R34.6). */
export type PrecedenceEntry = ReasonCode | 'MATCHING_RETRY_RESOLUTION';

export const INTAKE_PRECEDENCE: readonly PrecedenceEntry[] = [
  'ENVIRONMENT_RESET_IN_PROGRESS',
  'ENVIRONMENT_GENERATION_MISMATCH',
  'CALLER_IDENTITY_MISMATCH',
  'GOVERNANCE_CONTEXT_INCOMPLETE',
  'IDEMPOTENCY_KEY_CONFLICT',
  'MATCHING_RETRY_RESOLUTION',
  'POLICY_EVALUATION_FAILED',
  'AGENT_NOT_REGISTERED',
  'AGENT_NOT_ACTIVE',
  'AGENT_VERSION_MISMATCH',
  'USE_CASE_NOT_ACTIVE',
  'ACTION_CATEGORY_SUSPENDED',
  'PURPOSE_NOT_APPROVED',
  'PROHIBITED_FIELD_REQUESTED',
  'DATASET_ACCESS_NOT_APPROVED',
  'TOOL_ACCESS_NOT_APPROVED',
  'HUMAN_APPROVAL_REQUIRED',
];

/** R33.2: approval decision. */
export const APPROVAL_DECISION_PRECEDENCE: readonly ReasonCode[] = [
  'ENVIRONMENT_RESET_IN_PROGRESS',
  'CALLER_IDENTITY_MISMATCH',
  'APPROVER_NOT_ELIGIBLE',
  'APPROVAL_EXPIRED',
  'APPROVAL_INVALIDATED',
  'APPROVAL_TASK_NOT_PENDING',
  'POLICY_APPLICABILITY_UNKNOWN',
  'REQUESTER_CANNOT_APPROVE',
  'APPROVER_NOT_ELIGIBLE',
  'APPROVAL_REQUEST_MISMATCH',
  'APPROVAL_PARAMETERS_NOT_VISIBLE',
];

/** R33.3: explicit execution attempt (duplicates mirror the requirement text; the first occurrence ranks). */
export const EXECUTION_PRECEDENCE: readonly ReasonCode[] = [
  'ENVIRONMENT_RESET_IN_PROGRESS',
  'ENVIRONMENT_GENERATION_MISMATCH',
  'ACTION_IN_PROGRESS',
  'ACTION_ALREADY_EXECUTED',
  'APPROVAL_ALREADY_USED',
  'APPROVAL_REQUEST_MISMATCH',
  'HUMAN_APPROVAL_REQUIRED',
  'POLICY_APPLICABILITY_UNKNOWN',
  'REQUEST_PARAMETERS_CHANGED',
  'AGENT_NOT_ACTIVE',
  'AGENT_VERSION_MISMATCH',
  'USE_CASE_NOT_ACTIVE',
  'ACTION_CATEGORY_SUSPENDED',
  'PURPOSE_NOT_APPROVED',
  'PROHIBITED_FIELD_REQUESTED',
  'RESOURCE_VERSION_CHANGED',
  'DATASET_ACCESS_NOT_APPROVED',
  'TOOL_ACCESS_NOT_APPROVED',
  'POLICY_APPLICABILITY_UNKNOWN',
  'HUMAN_APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'APPROVAL_POLICY_CHANGED',
  'APPROVAL_INVALIDATED',
  'REQUESTER_CANNOT_APPROVE',
  'AUDIT_WRITE_FAILED',
];

/** R33.4: conditions that can confirm a Hard Authorization Denial at release: AGENT_NOT_ACTIVE through TOOL_ACCESS_NOT_APPROVED. */
export const RELEASE_RECHECK_DENIAL_CODES: readonly ReasonCode[] = EXECUTION_PRECEDENCE.slice(
  EXECUTION_PRECEDENCE.indexOf('AGENT_NOT_ACTIVE'),
  EXECUTION_PRECEDENCE.indexOf('TOOL_ACCESS_NOT_APPROVED') + 1,
);

/** Picks the primary code: the finding code that ranks first in the table. Returns null when none ranks. */
export function selectPrimary(
  codes: readonly ReasonCode[],
  table: readonly PrecedenceEntry[],
): ReasonCode | null {
  let best: ReasonCode | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const code of new Set(codes)) {
    const rank = table.indexOf(code);
    if (rank !== -1 && rank < bestRank) {
      best = code;
      bestRank = rank;
    }
  }
  return best;
}
