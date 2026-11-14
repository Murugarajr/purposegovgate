import { LIFECYCLE_CODES, type ReasonCode } from './reason-codes';

export type Audience = 'agent' | 'authorized';

export interface ExplainContext {
  resourceName?: string;
  agentName?: string;
}

const GENERIC_LIFECYCLE = 'This request is not permitted at this time.';

/**
 * Deterministic explanation templates keyed by primary reason code (R11.14). Output depends only on the code, the
 * audience and the supplied context. Lifecycle codes stay generic for agents (R11.12). AI text is never used here.
 */
export function explain(code: ReasonCode | null, ctx: ExplainContext = {}, audience: Audience = 'agent'): string {
  const resource = ctx.resourceName ?? 'the requested resource';
  const agent = ctx.agentName ?? 'The agent';
  if (code === null) return 'Allowed under configured policy.';
  if (LIFECYCLE_CODES.has(code) && audience === 'agent') return GENERIC_LIFECYCLE;
  switch (code) {
    case 'AGENT_NOT_REGISTERED':
      return 'No registered agent matches the authenticated caller.';
    case 'AGENT_NOT_ACTIVE':
      return `${agent} is registered but its lifecycle state does not allow it to act.`;
    case 'USE_CASE_NOT_ACTIVE':
      return `The use case linked to ${agent} is not active.`;
    case 'ACTION_CATEGORY_SUSPENDED':
      return `The requested action category is suspended for the use case linked to ${agent}.`;
    case 'AGENT_VERSION_MISMATCH':
      return 'The requested agent version does not match the registered active version.';
    case 'PURPOSE_NOT_APPROVED':
      return 'The declared purpose does not match the approved purpose of the use case.';
    case 'PROHIBITED_FIELD_REQUESTED':
      return `Denied: the request includes a field classified PROHIBITED in ${resource}.`;
    case 'DATASET_ACCESS_NOT_APPROVED':
      return `Denied: ${resource} is outside the agent's approved purpose and data scope.`;
    case 'TOOL_ACCESS_NOT_APPROVED':
      return `Denied: ${resource} is outside the agent's approved purpose and tool scope.`;
    case 'HUMAN_APPROVAL_REQUIRED':
      return 'This action requires approval from the accountable owner before it can run.';
    case 'GOVERNANCE_CONTEXT_INCOMPLETE':
      return 'Required governance context is missing or invalid, so the request was not evaluated for execution.';
    case 'POLICY_EVALUATION_FAILED':
      return 'The policy could not be evaluated, so nothing was executed.';
    case 'CALLER_IDENTITY_MISMATCH':
      return 'An identity supplied in the request does not match the authenticated identity.';
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return 'This idempotency key was already used for a request with different parameters.';
    case 'ENVIRONMENT_GENERATION_MISMATCH':
      return 'The request belongs to a different environment generation.';
    case 'ENVIRONMENT_RESET_IN_PROGRESS':
      return 'The environment is in maintenance mode and accepts no new work.';
    case 'ACTION_IN_PROGRESS':
      return 'Another attempt for this request is in progress.';
    case 'ACTION_ALREADY_EXECUTED':
      return 'This request already completed; no further effect was applied.';
    case 'INTEGRATION_RETIRED':
      return 'The integration this request was submitted through was retired, so the open request was closed. Nothing was executed by the closure.';
    case 'AUDIT_WRITE_FAILED':
      return 'Required audit evidence could not be recorded, so nothing was executed.';
    default:
      return `Not permitted (${code}).`;
  }
}
