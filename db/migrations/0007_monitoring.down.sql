-- Refuses while monitoring evidence exists: down would destroy alerts, priced usage facts, configuration history or the versions recorded on drafts.
-- Nothing is deleted to make it pass.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM alerts) OR EXISTS (SELECT 1 FROM alert_evidence) OR EXISTS (SELECT 1 FROM usage_facts) OR EXISTS (SELECT 1 FROM monitor_processed)
     OR EXISTS (SELECT 1 FROM monitoring_config_versions WHERE version > 1) OR EXISTS (SELECT 1 FROM phrase_lists WHERE version > 1)
     OR EXISTS (SELECT 1 FROM draft_checks WHERE check_config_version <> 1) THEN
    RAISE EXCEPTION 'monitoring evidence exists; refusing to drop it';
  END IF;
END $$;
-- Privileges on the tables that stay. (Tables dropped below take theirs with them.)
REVOKE ALL ON system_state, agents, use_cases, use_case_owners, datasets, tools, models, vendors, use_case_assets, permissions, policy_rules, policy_versions,
  decisions, audit_events, execution_attempts, draft_checks, accounts, integrations, approval_tasks, action_requests FROM pgg_view;
DROP TABLE IF EXISTS monitor_check_status, monitor_state, usage_facts, monitor_processed, alert_evidence, alerts CASCADE;
DROP FUNCTION IF EXISTS guard_alert_update();
DROP INDEX IF EXISTS audit_read_commits_by_time;
DROP INDEX IF EXISTS draft_checks_by_time;
DROP INDEX IF EXISTS execution_attempts_by_time;
DROP INDEX IF EXISTS decisions_by_time;
ALTER TABLE draft_checks DROP COLUMN IF EXISTS check_config_version;
-- The lock guard fires on DELETE and TRUNCATE; the version-1 rows are the migration's own, removed with the tables.
DROP TABLE IF EXISTS phrase_lists, monitoring_config_versions CASCADE;
