import { z } from 'zod';

export const OPERATIONS = ['READ', 'WRITE', 'EXTERNAL_COMMUNICATION', 'FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE'] as const;
export const ENVIRONMENTS = ['DEV', 'STAGING', 'PRODUCTION'] as const;
/** Per-value cap of `params` (S4 amendment): 256 characters, except the keys listed here. Only the publish `message` may be longer. */
export const DEFAULT_PARAM_VALUE_MAX = 256;
export const PARAM_VALUE_LIMITS: Record<string, number> = { message: 2000 };
const PARAM_VALUE_MAX = 2000;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Action request body (R10.2). Unknown fields are rejected (R10.3). Identity fields are optional claims only. */
export const ActionRequestBodySchema = z
  .strictObject({
    agent_id: z.uuid().optional(),
    requester_user_id: z.uuid().optional(),
    agent_version: z.string().min(1).max(64),
    action_type: z.enum(['DATA_ACCESS', 'TOOL_INVOCATION']),
    resource_type: z.enum(['DATASET', 'TOOL']),
    resource_id: z.uuid(),
    resource_version: z.string().min(1).max(64),
    operation: z.enum(OPERATIONS),
    requested_fields: z.array(z.string().min(1).max(64)).max(50).default([]),
    declared_purpose: z.string().min(1).max(500),
    environment: z.enum(ENVIRONMENTS),
    params: z.record(z.string().min(1).max(64), z.string().max(PARAM_VALUE_MAX)).default({}),
    idempotency_key: z.string().regex(IDEMPOTENCY_KEY_PATTERN),
    environment_generation: z.uuid(),
    correlation_id: z.uuid(),
    request_timestamp: z.iso.datetime(),
  })
  .refine((b) => (b.action_type === 'DATA_ACCESS') === (b.resource_type === 'DATASET'), {
    message: 'action_type DATA_ACCESS requires resource_type DATASET, and TOOL_INVOCATION requires TOOL',
    path: ['resource_type'],
  })
  .refine((b) => b.action_type !== 'DATA_ACCESS' || b.requested_fields.length > 0, {
    message: 'DATA_ACCESS requires at least one requested field',
    path: ['requested_fields'],
  })
  .refine((b) => Object.keys(b.params).length <= 20, { message: 'params has too many keys', path: ['params'] })
  .superRefine((b, ctx) => {
    for (const [k, v] of Object.entries(b.params)) {
      if (v.length > (PARAM_VALUE_LIMITS[k] ?? DEFAULT_PARAM_VALUE_MAX)) ctx.addIssue({ code: 'custom', message: `params.${k} is too long`, path: ['params', k] });
    }
  });

export type ActionRequestBody = z.infer<typeof ActionRequestBodySchema>;

export const LoginBodySchema = z.strictObject({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
});

/** POST /api/v1/approval-tasks/{id}/decision. The approver is never named in the body: it comes from the session (R12.7). */
export const ApprovalDecisionBodySchema = z.strictObject({
  decision: z.enum(['APPROVE', 'REJECT']),
  request_digest: z.string().regex(/^[0-9a-f]{64}$/, 'must be the 64-character digest shown with the task'),
  comment: z.string().max(500).optional(),
});

/** POST /gw/v1/actions/{id}/execute. No business parameters are accepted at execution time. approval_id is only ever checked. */
export const ExecuteBodySchema = z.strictObject({ approval_id: z.uuid().optional() });

export const DemoChatBodySchema = z.strictObject({ message: z.string().min(1).max(500) });

/** Turn the Zod issues into field-level errors that never echo submitted values (R10.3). */
export function fieldErrors(error: z.ZodError): { field: string; message: string }[] {
  return error.issues.map((i) => ({ field: i.path.join('.') || '(body)', message: i.message }));
}
