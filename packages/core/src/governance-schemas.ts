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
/**
 * R2.3: the exact metadata of an Integration: name, Vendor, version, owner, description and status. Every field is required (R2.4: a record that omits one is
 * rejected and each missing field is identified). The Agent link is what the Gateway maps a credential to (R9.1). There is no field for a credential:
 * credentials are issued only by the operator on the server and never pass through this body or its response.
 */
const required = { error: 'required' } as const;
const reqText = (max: number) => z.string(required).trim().min(1, 'required').max(max);
export const IntegrationRegisterSchema = z.strictObject({
  name: reqText(200),
  vendor_id: z.uuid({ error: 'required: a registered Vendor' }),
  version: reqText(100),
  owner_account_id: z.uuid({ error: 'required: the owner account' }),
  description: reqText(2000),
  agent_id: z.uuid({ error: 'required: the Agent this integration authenticates' }),
  status: z.enum(['ACTIVE', 'RETIRED'], { error: 'required: ACTIVE or RETIRED' }),
});
export const IntegrationRetireSchema = z.strictObject({ reason: GovReason });
export type IntegrationRegister = z.infer<typeof IntegrationRegisterSchema>;
export const BlockedInvalidateSchema = z.strictObject({ reason: GovReason });
export type SuspensionTarget = z.infer<typeof SuspensionTargetSchema>;
export type OwnersBody = z.infer<typeof OwnersBodySchema>;
