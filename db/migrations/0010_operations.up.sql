-- S6 tasks 27.1 and 27.2: process heartbeats for Quiescence, and the narrow, READ-ONLY grants the operator reset and maintenance commands need.
-- Only the server writes a heartbeat (the agent has no database access and writes none). The CLI never writes requests, attempts or leases, and never reads stored model output.
CREATE TABLE process_heartbeats (
  process text NOT NULL CHECK (process = 'server'),
  instance_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (process, instance_id)
);
CREATE INDEX process_heartbeats_by_time ON process_heartbeats (heartbeat_at);
-- The application role writes its own heartbeat row and removes it on a clean stop. Nothing else about it can change. Not a governance table, so no governance lock is taken.
GRANT SELECT, INSERT, DELETE ON process_heartbeats TO pgg_app;
GRANT UPDATE (heartbeat_at) ON process_heartbeats TO pgg_app;
-- The operator reads what Quiescence, inspection and the redacted export need. Column lists keep Material Parameters, request digests and requester references out of reach, as for the view role.
-- There is deliberately no grant on model_outputs, late_results, sessions, requester_session_refs, idempotency_mappings or mcp_tokens.
GRANT SELECT ON process_heartbeats, dispatch_leases, execution_attempts, decisions, operation_receipts, draft_checks TO pgg_operator;
GRANT SELECT (id, environment_generation, integration_id, requester_account_id, agent_id, action_class, action_type, resource_type, resource_id, operation, status, previous_status,
  primary_reason_code, correlation_id, created_at, dispatched_at) ON action_requests TO pgg_operator;
GRANT SELECT (id, request_id, use_case_id, required_role, status, invalidation_reason, expires_at, decided_by, decided_at, created_at) ON approval_tasks TO pgg_operator;
GRANT SELECT (id, task_id, request_id, approver_account_id, approver_role, policy_version, has_comment, status, invalidation_reason, expires_at, consumed_at, created_at) ON approvals TO pgg_operator;
-- The operator may change only the maintenance fields of system_state (the generation and the digest key ID are never updated by anything but the owner-run teardown).
REVOKE UPDATE ON system_state FROM pgg_operator;
GRANT UPDATE (mode, reset_phase, entered_by) ON system_state TO pgg_operator;
