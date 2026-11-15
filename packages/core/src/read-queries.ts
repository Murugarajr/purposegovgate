import { z } from 'zod';
import { SETTABLE_ALERT_STATUSES } from './monitoring';
// Validated, bounded query strings and bodies of the S5 read side (human views and the MCP read API). All strict: an unknown parameter is a validation error, and every value is
// bounded, so a call can never ask for more than a page, or for an identifier that is not one.
const uuid = z.uuid();
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'an upper-case code');
const limit = z.coerce.number().int().min(1).max(100);
export const AuditQuerySchema = z.strictObject({
  request_id: uuid.optional(),
  agent_id: uuid.optional(),
  action: code.optional(),
  resource_type: code.optional(),
  decision: z.enum(['ALLOW', 'DENY', 'REQUIRE_APPROVAL', 'UNKNOWN_OR_INCOMPLETE']).optional(),
  reason_code: code.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  before_seq: z.string().regex(/^\d{1,18}$/, 'a sequence number').optional(),
  limit: limit.optional(),
});
export type AuditQuery = z.infer<typeof AuditQuerySchema>;
export const DenialsQuerySchema = z.strictObject({ agent_id: uuid.optional(), limit: limit.optional() });
export const AlertStatusBodySchema = z.strictObject({ status: z.enum(SETTABLE_ALERT_STATUSES), reason: z.string().trim().max(500).optional() });
/** The MCP read API: each tool's validated input. `limit` is always bounded. */
export const ReadListQuerySchema = z.strictObject({ limit: limit.optional() });
export const ReadTimelineQuerySchema = z.strictObject({ limit: z.coerce.number().int().min(1).max(200).optional() });
export const ReadAlertsQuerySchema = z.strictObject({ kind: z.enum(['alerts', 'denials', 'both']).optional(), limit: limit.optional() });
