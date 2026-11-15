import { z } from 'zod';
// The six read-only MCP tools (task 23, R22.1, design S5 amendment 1). This list is the WHOLE surface: there is no tool that creates or changes a Permission, decides an Approval Task,
// edits Policy, suspends or resumes anything, changes or deletes an Audit Event, or triggers a reset (R22.2). Each tool is one GET of one `/api/v1/read/*` route, authorized by the server
// against the token's scope, the account's current roles and object-level visibility. Inputs are validated and bounded here and again by the server.
const id = z.uuid();
const limit = (max: number) => z.number().int().min(1).max(max).optional();
export interface ToolDef {
  name: string;
  title: string;
  description: string;
  /** The read scope the token must carry (the server checks it on every call). */
  scope: 'read:agents' | 'read:scope' | 'read:approvals' | 'read:audit' | 'read:alerts' | 'read:explain';
  schema: z.ZodType<Record<string, unknown>>;
  /** The route, relative to the API origin. Always under `/api/v1/read/`. */
  path: (args: any) => string;
  query: (args: any) => Record<string, string | number | undefined>;
}
export const TOOLS: readonly ToolDef[] = [
  {
    name: 'list_agents', title: 'List registered Agents', scope: 'read:agents',
    description: 'Lists the registered Agents you may see, with their lifecycle status (DRAFT, ACTIVE, SUSPENDED or RETIRED), version, environment, use case and risk tier. A risk tier is an internal governance classification under configured policy. Read-only.',
    schema: z.strictObject({ limit: limit(100) }), path: () => '/api/v1/read/agents', query: (a) => ({ limit: a.limit }),
  },
  {
    name: 'get_agent_scope', title: "An Agent's approved scope", scope: 'read:scope',
    description: "Returns one Agent's approved Datasets and fields, Tools and operations, environments and expiry times, as field NAMES only. Never returns a data value. Read-only.",
    schema: z.strictObject({ agent_id: id }), path: (a) => `/api/v1/read/agents/${a.agent_id}/scope`, query: () => ({}),
  },
  {
    name: 'get_pending_approvals', title: 'Pending approval tasks', scope: 'read:approvals',
    description: 'Returns the pending Approval Tasks the authenticated account could see in the approval queue. It cannot approve or reject anything and does not return the request digest. Read-only.',
    schema: z.strictObject({ limit: limit(100) }), path: () => '/api/v1/read/approvals/pending', query: (a) => ({ limit: a.limit }),
  },
  {
    name: 'get_request_audit_timeline', title: 'Audit timeline of one request', scope: 'read:audit',
    description: 'Returns the audit timeline of one Action Request in sequence order (allocation order, not commit order). Payloads are redacted. Findings appear only for roles allowed to see them. Read-only.',
    schema: z.strictObject({ request_id: id, limit: limit(200) }), path: (a) => `/api/v1/read/requests/${a.request_id}/audit`, query: (a) => ({ limit: a.limit }),
  },
  {
    name: 'list_alerts_and_violations', title: 'Alerts and recorded policy denials', scope: 'read:alerts',
    description: 'Returns the active Alerts and, separately, the recorded policy denials you may see. A recorded policy denial is a decision of the gate under configured policy with its reason code; it is not a determination of a legal or regulatory violation. Read-only.',
    schema: z.strictObject({ kind: z.enum(['alerts', 'denials', 'both']).optional(), limit: limit(100) }), path: () => '/api/v1/read/alerts', query: (a) => ({ kind: a.kind, limit: a.limit }),
  },
  {
    name: 'explain_decision', title: 'Explain a recorded Decision', scope: 'read:explain',
    description: 'Returns the plain-language explanation of one recorded Decision, generated from a fixed template keyed by its reason code. The text is not AI-generated and reading it changes no Decision. Read-only.',
    schema: z.strictObject({ decision_id: id }), path: (a) => `/api/v1/read/decisions/${a.decision_id}/explanation`, query: () => ({}),
  },
];
export const TOOL_NAMES = TOOLS.map((t) => t.name);
