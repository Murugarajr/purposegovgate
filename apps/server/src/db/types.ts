import type { ColumnType, Generated } from 'kysely';

/** jsonb columns are written as JSON strings (node-pg would turn JS arrays into array literals) and read as parsed values. */
type Jsonb = ColumnType<any, string, string>;
type Bytes = ColumnType<Buffer, Buffer, Buffer>;
type Ts = ColumnType<Date, Date | string, Date | string>;
type GenTs = ColumnType<Date, Date | string | undefined, Date | string>;

type Lifecycle = 'DRAFT' | 'ACTIVE' | 'SUSPENDED' | 'RETIRED';

export interface Database {
  system_state: {
    singleton: Generated<boolean>;
    environment_generation: string;
    mode: Generated<'NORMAL' | 'MAINTENANCE'>;
    reset_phase: string | null;
    digest_key_id: string;
    entered_by: string | null;
    created_at: GenTs;
  };
  accounts: {
    id: string;
    username: string;
    display_name: string;
    password_hash: string;
    roles: string[];
    active: Generated<boolean>;
    created_at: GenTs;
  };
  sessions: {
    id_hash: string;
    account_id: string;
    csrf_secret: string;
    created_at: GenTs;
    last_seen_at: GenTs;
  };
  vendors: { id: string; name: string; description: string; owner_account_id: string; status: string };
  models: { id: string; name: string; version: string; vendor_id: string; owner_account_id: string; description: string; status: string };
  use_cases: {
    id: string;
    name: string;
    description: string;
    intended_purpose: string;
    risk_tier: string;
    deployment_environment: string;
    status: Lifecycle;
    version: Generated<number>;
  };
  use_case_owners: { use_case_id: string; role: string; account_id: string };
  agents: {
    id: string;
    name: string;
    version: string;
    description: string;
    environment: string;
    approved_purpose: string;
    use_case_id: string;
    owner_account_id: string;
    status: Lifecycle;
  };
  integrations: {
    id: string;
    name: string;
    description: string;
    agent_id: string;
    vendor_id: string | null;
    /** NULL until the operator issues a credential: metadata registration alone never makes an integration authenticatable. */
    key_hash: string | null;
    status: 'ACTIVE' | 'RETIRED';
    /** R2.3. NULL only for an operator-seeded row whose real values were never recorded. */
    version: string | null;
    owner_account_id: string | null;
    /** The Administrator who registered it through the application. NULL for an operator-seeded row. */
    registered_by: string | null;
  };
  datasets: {
    id: string;
    name: string;
    version: string;
    owner_account_id: string;
    classification: string;
    description: string;
    source_system: string;
    approved_purposes: Jsonb;
    status: 'ACTIVE' | 'RETIRED';
    fields: Jsonb;
  };
  tools: {
    id: string;
    name: string;
    provider_vendor_id: string;
    operation: string;
    risk_level: string;
    owner_account_id: string;
    description: string;
    version: string;
    status: 'ACTIVE' | 'RETIRED';
  };
  use_case_assets: { use_case_id: string; asset_type: string; asset_id: string };
  permissions: {
    id: string;
    agent_id: string;
    resource_type: 'DATASET' | 'TOOL';
    resource_id: string;
    resource_versions: string[];
    purpose: string;
    operation: string;
    environment: string;
    allowed_fields: string[] | null;
    valid_from: Ts;
    valid_until: Ts;
    created_by: string;
    status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  };
  policy_rules: {
    rule_id: string;
    revision: number;
    scope_agent: string;
    scope_use_case: string;
    scope_purpose: string;
    scope_resource: string;
    scope_operation: string;
    scope_environment: string;
    enforcement: Jsonb;
    documentation: string;
  };
  policy_versions: { version: string; created_at: GenTs; created_by: string };
  config_versions: {
    version: number;
    document_sha256: string;
    applied_by: string;
    applied_at: GenTs;
    /** The governance document, or null with `document_absent_reason` set (rows that predate S3 only have a hash). */
    document: Jsonb | null;
    document_absent_reason: string | null;
  };
  requester_session_refs: {
    ref_hash: string;
    account_id: string;
    integration_id: string;
    environment_generation: string;
    created_at: GenTs;
    expires_at: Ts;
  };
  action_requests: {
    id: string;
    environment_generation: string;
    integration_id: string;
    requester_account_id: string | null;
    agent_id: string;
    action_class: 'LOCAL_READ' | 'LOCAL_WRITE' | 'HOSTED';
    action_type: string;
    resource_type: string;
    resource_id: string;
    operation: string;
    material_params: Jsonb;
    request_digest: Bytes;
    digest_key_id: string;
    scope_values: Jsonb;
    status: string;
    previous_status: string | null;
    primary_reason_code: string | null;
    correlation_id: string;
    idempotency_key: string;
    client_timestamp: Ts | null;
    intake_attempt_id: string;
    created_at: GenTs;
    dispatched_at: Ts | null;
  };
  idempotency_mappings: {
    environment_generation: string;
    integration_id: string;
    requester_account_id: string;
    idempotency_key: string;
    request_id: string;
    request_digest: Bytes;
    created_at: GenTs;
  };
  decisions: {
    id: string;
    request_id: string;
    kind: string;
    decision: string;
    primary_code: string | null;
    findings: Jsonb;
    applicable_rule_set: Jsonb;
    rule_scope_values: Jsonb | null;
    policy_version: string;
    decided_by: 'POLICY_ENGINE' | 'HUMAN';
    created_at: GenTs;
  };
  audit_events: {
    seq: Generated<string>;
    event_id: string;
    ts: GenTs;
    actor_id: string;
    actor_type: 'AGENT' | 'USER' | 'SYSTEM';
    action: string;
    resource_type: string;
    resource_id: string;
    request_id: string | null;
    decision: string | null;
    reason_code: string | null;
    findings: Jsonb | null;
    correlation_id: string | null;
    policy_version: string | null;
    payload_summary: Jsonb;
    environment_generation: string | null;
  };
  approval_tasks: {
    id: string;
    request_id: string;
    use_case_id: string;
    required_role: 'BUSINESS_OWNER' | 'DATA_OWNER' | 'SECURITY_OWNER' | 'LEGAL_OWNER';
    request_digest: Bytes;
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'INVALIDATED';
    invalidation_reason: string | null;
    expires_at: Ts;
    decided_by: string | null;
    decided_at: Ts | null;
    created_at: GenTs;
  };
  approvals: {
    id: string;
    task_id: string;
    request_id: string;
    request_digest: Bytes;
    approver_account_id: string;
    approver_role: 'BUSINESS_OWNER' | 'DATA_OWNER' | 'SECURITY_OWNER' | 'LEGAL_OWNER';
    policy_version: string;
    applicable_rule_set: Jsonb;
    has_comment: boolean;
    status: 'APPROVED' | 'CONSUMED' | 'EXPIRED' | 'INVALIDATED';
    invalidation_reason: string | null;
    expires_at: Ts;
    consumed_at: Ts | null;
    created_at: GenTs;
  };
  execution_attempts: { attempt_id: string; request_id: string; kind: 'LOCAL' | 'HOSTED'; outcome: string; dispatch_attempt_id: ColumnType<string | null, string | null | undefined, never>; start_id: ColumnType<string | null, string | null | undefined, never>; created_at: GenTs };
  dispatch_leases: { request_id: string; dispatch_attempt_id: string; owner_process: string; heartbeat_at: GenTs; released_at: Date | null };
  model_outputs: { request_id: string; dispatch_attempt_id: string; output: string; output_sha256: string; stored_at: GenTs };
  late_results: { id: string; request_id: string; dispatch_attempt_id: string; received_at: Date; summary: Jsonb };
  draft_checks: { request_id: string; dispatch_attempt_id: string; output_length: number; length_ok: boolean; phrase_matches: Jsonb; phrase_list_version: string; template_version: string; failing: boolean; check_config_version: Generated<number>; created_at: GenTs };
  monitoring_config_versions: { version: number; config: Jsonb; created_by: string; created_at: GenTs; reason: string };
  phrase_lists: { version: number; phrases: string[]; created_by: string; created_at: GenTs; reason: string };
  alerts: {
    id: string;
    check_id: string;
    agent_id: string;
    resource_id: string;
    operation: string;
    status: Generated<'OPEN' | 'ACKNOWLEDGED' | 'INVESTIGATING' | 'RESOLVED' | 'FALSE_POSITIVE'>;
    severity: string;
    threshold: Jsonb;
    window_seconds: number | null;
    config_version: number;
    last_config_version: number;
    first_observed_value: string | number;
    observed_value: string | number;
    use_case_id: string;
    owner_role: string;
    owner_account_id: string | null;
    recommended_action: string;
    first_seen_at: Ts;
    last_seen_at: Ts;
    evidence_count: Generated<number>;
    status_changed_by: string | null;
    status_changed_at: Ts | null;
  };
  alert_evidence: { alert_id: string; source_type: string; source_id: string; request_id: string | null; config_version: number; observed_value: string | number; recorded_at: GenTs };
  monitor_processed: { source_type: string; source_id: string; processed_at: GenTs };
  process_heartbeats: { process: 'server'; instance_id: string; started_at: GenTs; heartbeat_at: GenTs };
  usage_starts: { start_id: string; request_id: string; agent_id: string; kind: 'MODEL' | 'TOOL'; units: string | number; config_version: number; started_at: Ts; recorded_at: GenTs };
  usage_facts: { fact_id: string; request_id: string; agent_id: string; kind: 'MODEL' | 'TOOL'; units: string | number; config_version: number; occurred_at: Ts; recorded_at: GenTs };
  monitor_state: { singleton: Generated<boolean>; last_scan_at: Ts; gap_from: Ts | null; gap_to: Ts | null };
  monitor_check_status: { check_id: string; status: 'EVALUATED' | 'NOT_EVALUATED'; reason: string | null; last_attempt_at: Ts; last_evaluated_at: Ts | null; config_version: number | null };
  mcp_tokens: {
    id: string;
    account_id: string;
    token_hash: string;
    display_prefix: string;
    scopes: string[];
    created_by_operator: string;
    created_at: GenTs;
    expires_at: Ts;
    revoked_at: Ts | null;
    revoked_by_operator: string | null;
    revoke_reason: string | null;
    last_used_at: Ts | null;
  };
  operation_receipts: {
    request_id: string;
    outcome_reference: string;
    operation_type: string;
    completed_at: Ts;
    completion_status: string;
    target_ref: string | null;
  };
  suspensions: {
    suspension_id: string;
    target_type: 'AGENT' | 'ACTION_CATEGORY';
    agent_id: string | null;
    use_case_id: string | null;
    operation: string | null;
    reason: string;
    suspended_by: string;
    suspended_at: Ts;
    resumed_by: string | null;
    resumed_at: Ts | null;
    resume_reason: string | null;
  };
  suspension_requests: {
    id: string;
    target_type: 'AGENT' | 'ACTION_CATEGORY';
    agent_id: string | null;
    use_case_id: string;
    operation: string | null;
    reason: string;
    requested_by: string;
    requested_at: GenTs;
    status: Generated<'OPEN' | 'APPLIED' | 'DECLINED' | 'WITHDRAWN'>;
    decided_by: string | null;
    decided_at: Ts | null;
    applied_suspension_id: string | null;
  };
  risk_tier_proposals: {
    id: string;
    use_case_id: string;
    from_tier: 'CRITICAL';
    to_tier: 'LOW' | 'MEDIUM' | 'HIGH';
    reason: string;
    base_revision: number;
    proposed_record: Jsonb;
    proposed_change_digest: Bytes;
    proposed_by_account: string;
    status: Generated<'PENDING' | 'APPROVED_APPLIED' | 'REJECTED' | 'EXPIRED' | 'STALE'>;
    created_at: Ts;
    expires_at: Ts;
    decided_by_account: string | null;
    decided_at: Ts | null;
  };
  refund_requests_demo: { refund_id: Generated<string>; request_id: string; amount_minor: string; currency: string; target_id: string; created_at: GenTs };
  support_tickets_demo: { ticket_id: string; subject: string; status: string; summary: string; customer_email: string };
  product_kb_demo: { article_id: string; title: string; body: string };
  hr_records_demo: { employee_id: string; department: string; salary_band: string; performance_notes: string };
}
