DROP TABLE IF EXISTS customer_messages_demo, refund_requests_demo, hr_records_demo, product_kb_demo, support_tickets_demo CASCADE;
DROP TABLE IF EXISTS audit_events, requester_session_refs, decisions, idempotency_mappings, action_requests CASCADE;
DROP TABLE IF EXISTS config_versions, policy_versions, policy_rules, permissions, use_case_assets, tools, datasets,
  integrations, agents, use_case_owners, use_cases, models, vendors CASCADE;
DROP TABLE IF EXISTS sessions, accounts, system_state CASCADE;
DROP FUNCTION IF EXISTS reject_mutation(), require_exclusive_governance_lock(), guard_request_update(), reject_request_delete() CASCADE;
