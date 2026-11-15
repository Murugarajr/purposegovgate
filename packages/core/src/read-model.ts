// S5 read side: wording and constants shared by the Dashboard, the Limitations view, the read API and the MCP tools. Pure data, no I/O.
/** R7.8: how a Risk Tier is labelled wherever it is shown, in a view, a read DTO or an export. */
export const RISK_TIER_LABEL = 'internal governance classification under configured Policy';
export const RISK_TIER_LEGEND = 'Risk tiers are internal governance classifications under configured Policy. They are not legal, regulatory or compliance determinations.';
/** R2.11. */
export const RECORDED_INVENTORY_LABEL =
  'Recorded Inventory of explicitly registered Assets. It is not a list of every AI system in an organization and it does not discover Assets automatically.';
/** D2: the label of the list derived from DENY Decisions and denied Re-evaluation Records. */
export const RECORDED_DENIALS_TITLE = 'Recorded policy denials';
export const RECORDED_DENIALS_NOTE =
  'Each entry is a denial recorded under configured policy, with its reason code. A recorded denial is a decision of the gate, not a determination that anything legal or regulatory was violated. Alerts are listed separately.';
/** R2.7 and EX-1: what the inventory shows when a value was never recorded. Nothing is invented. */
export const OWNER_NOT_RECORDED = 'Owner not recorded';
export const VERSION_NOT_RECORDED = 'Version not recorded';
/** The data-derived Limitations notice that appears only while a legacy seeded integration without a recorded owner or version exists (EX-1). */
export const EX1_NOTICE =
  'At least one Integration was created by the operator seed before application registration existed. Its version, owner and registration record are not recorded, and nothing has been invented for them. Requirement 2.7 (owners shown) and requirement 2.8 (Assets added only through explicit registration) are therefore not met for that record. This is a known exception that must be resolved before final submission.';
export interface Limitation {
  id: string;
  text: string;
  /** The requirement or intentional behavior the statement comes from. */
  source: string;
}
/** R25.4, in its order, then the intentional behaviors carried into implementation and the allowed-under-policy wording (R25.1, R24.9). */
export const LIMITATIONS: readonly Limitation[] = [
  { id: 'risk-tiers', source: 'R25.4, R7.8', text: 'Risk Tiers are internal governance classifications under configured Policy. They are not legal, regulatory or compliance determinations.' },
  { id: 'recorded-inventory', source: 'R25.4, R2.11', text: 'The inventory is a Recorded Inventory of explicitly registered Assets. It is not automatic discovery.' },
  { id: 'monitoring', source: 'R25.4, R18.17', text: 'Monitoring consists only of the Monitoring Checks in Requirement 18. It does not detect all hallucinations, drift, misuse or anomalies.' },
  { id: 'audit-storage', source: 'R25.4', text: 'Audit storage is append-only under normal application controls. It is not tamper-proof.' },
  { id: 'retention', source: 'R25.4', text: 'Retention settings are informational and are not enforced.' },
  { id: 'gateway-scope', source: 'R25.4, R24.9', text: 'The Gateway governs only the Supported Integration. Actions submitted outside it are not governed.' },
  { id: 'atomicity', source: 'R25.4', text: "Transactional atomicity covers only the System's own database." },
  { id: 'dispatch', source: 'R25.4', text: 'The System promises at most one application-initiated dispatch per Hosted Model Operation. It does not promise exactly-once provider execution, and it cannot recall inputs that were transmitted.' },
  { id: 'unrecorded-rejections', source: 'R25.4', text: 'Rejected attempts made while storage is unavailable can go unrecorded.' },
  { id: 'separation-of-duties', source: 'R25.4', text: 'Separation of duties is enforced per authenticated account.' },
  { id: 'delivered-information', source: 'R25.4', text: 'Output, receipts or data already delivered in a response cannot be recalled, and a recorded release does not prove that the client received it.' },
  { id: 'status-versus-retry', source: 'Intentional behavior 1', text: 'A status lookup by request ID or idempotency key returns permitted status metadata only. A matching retry of a committed local write may return the authorized, redacted Operation Receipt, with no second effect.' },
  { id: 'first-release', source: 'Intentional behavior 2', text: 'A confirmed hard authorization denial on the first release of a model result sets the request to OUTPUT_WITHHELD, which is terminal, so that result is withheld permanently. A denial on a later retrieval of an EXECUTED result withholds only that attempt and the status stays EXECUTED. If applicability cannot be determined, only the current attempt is withheld and the result stays pending release.' },
  { id: 'infrastructure-failure', source: 'Intentional behavior 3', text: 'An infrastructure failure (a lock timeout, a connection loss, an audit-write failure or a policy-engine exception) is not an authorization denial. It is reported as a response-only result and never sets OUTPUT_WITHHELD.' },
  { id: 'allowed-under-policy', source: 'R25.1, R25.3, R25.5', text: 'An ALLOW outcome means allowed under configured policy. No outcome is described as legally compliant or certified. The System does not claim to prevent all harmful actions and is not production-ready for audit retention or records-management compliance.' },
  { id: 'cost', source: 'R18.19', text: 'Every cost figure is a synthetic estimate in simulation units. It is not vendor billing or actual spend.' },
];
/** The six read scopes (design 2.6). There are no write scopes. */
export const READ_SCOPES = ['read:agents', 'read:scope', 'read:approvals', 'read:audit', 'read:alerts', 'read:explain'] as const;
export type ReadScope = (typeof READ_SCOPES)[number];
/** Token lifetime (design 2.6): default 7 days, maximum 30 days. */
export const MCP_TOKEN_DEFAULT_DAYS = 7;
export const MCP_TOKEN_MAX_DAYS = 30;
export const MCP_TOKEN_PREFIX = 'pggr_';
/** The roles that see Findings and lifecycle detail in lists (R11.13 for findings views as in the S2 timeline). */
export const FINDINGS_ROLES: readonly string[] = ['Administrator', 'Auditor', 'Reviewer'];
/** Roles that see every object in the registry and in audit views, with findings where R11.13 allows. */
export const ALL_OBJECT_ROLES: readonly string[] = ['Administrator', 'Auditor', 'Reviewer'];
export const OWNER_ROLE_LABELS: Record<string, string> = {
  BUSINESS_OWNER: 'Business Owner',
  DATA_OWNER: 'Data Owner',
  SECURITY_OWNER: 'Security Owner',
  LEGAL_OWNER: 'Legal Owner',
};
