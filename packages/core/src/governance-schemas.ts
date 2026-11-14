import { z } from 'zod';
import { OPERATIONS } from './schemas';

/** Request bodies of the governance endpoints (design 3.2.4, interface summary). All strict: an unknown field is a validation error. */
const uuid = z.uuid();
export const GovReason = z.string().trim().min(1, 'a reason is required').max(500);
export const OWNER_ROLE_KEYS = ['BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER'] as const;

export const SuspensionTargetSchema = z.discriminatedUnion('target_type', [
  z.strictObject({ target_type: z.literal('AGENT'), agent_id: uuid, reason: GovReason }),
  z.strictObject({ target_type: z.literal('ACTION_CATEGORY'), use_case_id: uuid, operation: z.enum(OPERATIONS), reason: GovReason }),
]);
export const ResumeBodySchema = z.strictObject({ reason: GovReason });
export const SuspensionRequestDecisionSchema = z.strictObject({ decision: z.enum(['APPLY', 'DECLINE']), reason: GovReason });
export const OwnersBodySchema = z.strictObject({
  use_case_id: uuid,
  assignments: z.array(z.strictObject({ role: z.enum(OWNER_ROLE_KEYS), account_id: uuid.nullable() })).min(1).max(4),
  new_status: z.enum(['DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED']).optional(),
  reason: GovReason,
});
export const PermissionRevokeSchema = z.strictObject({ permission_id: uuid, reason: GovReason });
/** The document is validated separately (GovernanceDocSchema) so the response can list field-level issues in a stable shape. */
export const ConfigApplyBodySchema = z.strictObject({ base_config_version: z.number().int().min(1), reason: GovReason, document: z.unknown() });
export const ConfigDiffBodySchema = z.strictObject({ document: z.unknown() });
export const ProposalDecisionSchema = z.strictObject({
  decision: z.enum(['APPROVE', 'REJECT']),
  proposed_change_digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export const BlockedInvalidateSchema = z.strictObject({ reason: GovReason });
export type SuspensionTarget = z.infer<typeof SuspensionTargetSchema>;
export type OwnersBody = z.infer<typeof OwnersBodySchema>;
