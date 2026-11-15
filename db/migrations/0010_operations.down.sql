-- Refuses while a heartbeat row exists: a row means a server process is, or just was, running against this database. Nothing is deleted to make it pass.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM process_heartbeats) THEN
    RAISE EXCEPTION 'a process heartbeat exists; stop the server first. Refusing to drop it';
  END IF;
END $$;
REVOKE ALL ON process_heartbeats FROM pgg_app, pgg_operator;
REVOKE SELECT ON dispatch_leases, execution_attempts, decisions, operation_receipts, draft_checks FROM pgg_operator;
REVOKE SELECT (id, environment_generation, integration_id, requester_account_id, agent_id, action_class, action_type, resource_type, resource_id, operation, status, previous_status,
  primary_reason_code, correlation_id, created_at, dispatched_at) ON action_requests FROM pgg_operator;
REVOKE SELECT (id, request_id, use_case_id, required_role, status, invalidation_reason, expires_at, decided_by, decided_at, created_at) ON approval_tasks FROM pgg_operator;
REVOKE SELECT (id, task_id, request_id, approver_account_id, approver_role, policy_version, has_comment, status, invalidation_reason, expires_at, consumed_at, created_at) ON approvals FROM pgg_operator;
REVOKE UPDATE (mode, reset_phase, entered_by) ON system_state FROM pgg_operator;
GRANT UPDATE ON system_state TO pgg_operator;
DROP TABLE IF EXISTS process_heartbeats CASCADE;
