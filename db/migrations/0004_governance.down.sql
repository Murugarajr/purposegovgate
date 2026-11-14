REVOKE INSERT, UPDATE, DELETE ON vendors, models, use_cases, use_case_owners, agents, datasets, tools, use_case_assets, permissions,
  policy_rules, policy_versions, config_versions FROM pgg_app;
DROP TABLE IF EXISTS suspension_requests, risk_tier_proposals, suspensions CASCADE;
DROP FUNCTION IF EXISTS guard_suspension_update(), guard_suspension_request_update(), guard_proposal_update(), reject_row_delete() CASCADE;
ALTER TABLE config_versions DROP CONSTRAINT IF EXISTS config_versions_document_xor;
ALTER TABLE config_versions DROP COLUMN IF EXISTS document, DROP COLUMN IF EXISTS document_absent_reason;
