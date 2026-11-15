// The single admission function (design 8.1, S6 amendment 5, R29.10, R29.22). Every path that can change state asks `admission(mode, operation)` and nothing else decides what MAINTENANCE
// (Reset Maintenance Mode) allows. The table is exhaustive: a new operation does not compile until it is classified.
export type SystemMode = 'NORMAL' | 'MAINTENANCE';
/** What MAINTENANCE does with an operation. */
export type MaintenanceRule = 'ALLOWED' | 'REFUSED';
export const MAINTENANCE_RULES = {
  // Refused: anything that begins work, decides, changes governance, executes, releases or exports (R29.10).
  INTAKE: 'REFUSED',
  APPROVAL_DECISION: 'REFUSED',
  GOVERNANCE_MUTATION: 'REFUSED', // suspensions, permissions, policy, owners, lifecycle, configuration, monitoring configuration
  ALERT_STATUS_CHANGE: 'REFUSED',
  EXECUTION_START: 'REFUSED',
  EXECUTION_COMMIT: 'REFUSED',
  OUTPUT_RELEASE: 'REFUSED',
  EVIDENCE_EXPORT: 'REFUSED', // it writes an audit event
  REQUESTER_SESSION_ISSUE: 'REFUSED', // the demo console's Requester Session Reference
  EXPIRY_SWEEP: 'REFUSED', // kept stopped: expiry changes governed state (S6 amendment 5)
  MONITOR_SCAN: 'REFUSED',
  OPERATOR_CREDENTIAL_CHANGE: 'REFUSED', // issue-integration-key, mcp-token issue and revoke
  // Allowed (R29.22 and the S6 amendments): narrowly defined operational writes and reads.
  VIEW_READ: 'ALLOWED', // read-only status queries and governance views, subject to their own authorization
  LOGIN: 'ALLOWED', // session creation and ending
  READ_API_TOKEN_USE: 'ALLOWED', // `last_used_at` of a read token. The read API stays read-only for business data.
  AUDIT_APPEND: 'ALLOWED', // required audit events
  HEARTBEAT_WRITE: 'ALLOWED',
  HOSTED_RESULT_RECORD: 'ALLOWED', // R29.22: until Quiescence
  DISPATCH_SWEEP: 'ALLOWED', // R29.22: unknown-outcome recording, until Quiescence
  OPERATOR_MAINTENANCE_COMMAND: 'ALLOWED', // reset, maintenance and the read-only listings
} as const satisfies Record<string, MaintenanceRule>;
export type AdmissionOperation = keyof typeof MAINTENANCE_RULES;
export const ADMISSION_OPERATIONS = Object.keys(MAINTENANCE_RULES) as AdmissionOperation[];
export interface AdmissionResult {
  admitted: boolean;
  /** Present only when refused. */
  code: 'ENVIRONMENT_RESET_IN_PROGRESS' | null;
}
export function admission(mode: SystemMode, operation: AdmissionOperation): AdmissionResult {
  if (mode === 'NORMAL' || MAINTENANCE_RULES[operation] === 'ALLOWED') return { admitted: true, code: null };
  return { admitted: false, code: 'ENVIRONMENT_RESET_IN_PROGRESS' };
}
/** The operations MAINTENANCE refuses, for documentation and tests. */
export const REFUSED_IN_MAINTENANCE = ADMISSION_OPERATIONS.filter((o) => MAINTENANCE_RULES[o] === 'REFUSED');
export const ALLOWED_IN_MAINTENANCE = ADMISSION_OPERATIONS.filter((o) => MAINTENANCE_RULES[o] === 'ALLOWED');
