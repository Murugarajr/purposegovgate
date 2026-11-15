-- S5 task 22.1: monitoring (R18). Versioned configuration and phrase lists are governance tables, so they are written only under the EXCLUSIVE governance lock.
-- Alerts and the monitor's own working tables are not governance tables: the monitor never changes a Permission, Policy, Agent, Use Case, Suspension or Approval (R18.14).
CREATE TABLE monitoring_config_versions (
  version integer PRIMARY KEY CHECK (version >= 1),
  config jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL
);
CREATE TABLE phrase_lists (
  version integer PRIMARY KEY CHECK (version >= 1),
  phrases text[] NOT NULL CHECK (cardinality(phrases) BETWEEN 1 AND 50),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL
);
-- Version 1 of each is the demonstration default (R18.1, R18.24, D3). Inserted before the lock trigger exists, so the migration needs no governance lock.
INSERT INTO monitoring_config_versions (version, config, created_by, reason) VALUES (1,
  '{"checks":{"MON-REPEATED-DENIAL":{"threshold":3,"window_minutes":10,"severity":"WARNING","recommended_action":"REVIEW"},"MON-UNAPPROVED-TOOL":{"severity":"HIGH","recommended_action":"SUSPEND_AGENT"},"MON-OUT-OF-SCOPE-DATA":{"severity":"HIGH","prohibited_field_severity":"CRITICAL","recommended_action":"SUSPEND_AGENT"},"MON-DATA-VOLUME":{"threshold":200,"window_minutes":60,"severity":"WARNING","recommended_action":"REVIEW"},"MON-TOOL-USAGE":{"threshold":30,"window_minutes":60,"severity":"WARNING","recommended_action":"REVIEW"},"MON-COST":{"threshold_units":5,"severity":"WARNING","recommended_action":"REVIEW"},"MON-OUTPUT-CHECK":{"min_length":20,"max_length":2000},"MON-OUTPUT-DRIFT":{"min_drafts":20,"recent_drafts":20,"failing_percent":25,"severity":"WARNING","recommended_action":"REVIEW"}},"costs":{"model_invocation":1,"tool_invocation":1}}'::jsonb,
  'migration-0007', 'demonstration defaults');
INSERT INTO phrase_lists (version, phrases, created_by, reason) VALUES (1,
  ARRAY['your refund has been processed', 'your refund has been issued', 'we have already refunded'], 'migration-0007', 'demonstration default list demo-phrases-v1');
CREATE TRIGGER monitoring_config_versions_append_only BEFORE UPDATE OR DELETE ON monitoring_config_versions FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER phrase_lists_append_only BEFORE UPDATE OR DELETE ON phrase_lists FOR EACH ROW EXECUTE FUNCTION reject_mutation();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['monitoring_config_versions', 'phrase_lists'] LOOP
    EXECUTE format(
      'CREATE TRIGGER gov_lock_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I
         FOR EACH STATEMENT EXECUTE FUNCTION require_exclusive_governance_lock()', t);
  END LOOP;
END $$;
-- The draft check records the exact configuration it ran under (D8). Rows written before S5 ran under the in-code defaults, which are version 1.
ALTER TABLE draft_checks ADD COLUMN check_config_version integer NOT NULL DEFAULT 1;
CREATE TABLE alerts (
  id uuid PRIMARY KEY,
  check_id text NOT NULL CHECK (check_id IN ('MON-REPEATED-DENIAL', 'MON-UNAPPROVED-TOOL', 'MON-OUT-OF-SCOPE-DATA', 'MON-DATA-VOLUME', 'MON-TOOL-USAGE', 'MON-COST', 'MON-OUTPUT-DRIFT')),
  agent_id uuid NOT NULL REFERENCES agents (id),
  resource_id text NOT NULL,
  operation text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'RESOLVED', 'FALSE_POSITIVE')),
  severity text NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'HIGH', 'CRITICAL')),
  -- The threshold configuration applied when the Alert was created (R18.11). `config_version` stays; `last_config_version` follows later matches.
  threshold jsonb NOT NULL,
  window_seconds integer,
  config_version integer NOT NULL,
  last_config_version integer NOT NULL,
  first_observed_value numeric NOT NULL,
  observed_value numeric NOT NULL,
  use_case_id uuid NOT NULL REFERENCES use_cases (id),
  owner_role text NOT NULL CHECK (owner_role IN ('BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER')),
  owner_account_id uuid REFERENCES accounts (id), -- NULL: the use case has no such owner, shown as unassigned (never invented)
  recommended_action text NOT NULL CHECK (recommended_action IN ('REVIEW', 'SUSPEND_AGENT')),
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  evidence_count integer NOT NULL DEFAULT 0,
  status_changed_by uuid REFERENCES accounts (id),
  status_changed_at timestamptz
);
-- Deduplication (R18.10): at most one open Alert per check, Agent, resource and operation.
CREATE UNIQUE INDEX alerts_one_open ON alerts (check_id, agent_id, resource_id, operation) WHERE status NOT IN ('RESOLVED', 'FALSE_POSITIVE');
CREATE INDEX alerts_by_agent ON alerts (agent_id, first_seen_at DESC);
CREATE FUNCTION guard_alert_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('RESOLVED', 'FALSE_POSITIVE') THEN
    RAISE EXCEPTION 'a closed alert is final' USING ERRCODE = 'PGG01';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.check_id IS DISTINCT FROM OLD.check_id OR NEW.agent_id IS DISTINCT FROM OLD.agent_id
     OR NEW.resource_id IS DISTINCT FROM OLD.resource_id OR NEW.operation IS DISTINCT FROM OLD.operation OR NEW.threshold IS DISTINCT FROM OLD.threshold
     OR NEW.window_seconds IS DISTINCT FROM OLD.window_seconds OR NEW.config_version IS DISTINCT FROM OLD.config_version
     OR NEW.first_observed_value IS DISTINCT FROM OLD.first_observed_value OR NEW.use_case_id IS DISTINCT FROM OLD.use_case_id
     OR NEW.owner_role IS DISTINCT FROM OLD.owner_role OR NEW.owner_account_id IS DISTINCT FROM OLD.owner_account_id
     OR NEW.first_seen_at IS DISTINCT FROM OLD.first_seen_at THEN
    RAISE EXCEPTION 'the original alert record is preserved' USING ERRCODE = 'PGG01';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER alerts_guard BEFORE UPDATE ON alerts FOR EACH ROW EXECUTE FUNCTION guard_alert_update();
CREATE TRIGGER alerts_no_delete BEFORE DELETE ON alerts FOR EACH ROW EXECUTE FUNCTION reject_row_delete();
-- Evidence is never changed or removed (R18.13). `source_type` names the table the reference points into.
CREATE TABLE alert_evidence (
  alert_id uuid NOT NULL REFERENCES alerts (id),
  source_type text NOT NULL CHECK (source_type IN ('DECISION', 'EXECUTION_ATTEMPT', 'AUDIT_EVENT', 'DRAFT_CHECK')),
  source_id uuid NOT NULL,
  request_id uuid REFERENCES action_requests (id),
  config_version integer NOT NULL,
  observed_value numeric NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_id, source_type, source_id)
);
CREATE TRIGGER alert_evidence_append_only BEFORE UPDATE OR DELETE ON alert_evidence FOR EACH ROW EXECUTE FUNCTION reject_mutation();
-- Each ingested fact counts once, however many scans or worker instances look at it (D7). Inserted in the same transaction as the alert change it caused.
CREATE TABLE monitor_processed (
  source_type text NOT NULL CHECK (source_type IN ('DECISION', 'EXECUTION_ATTEMPT')),
  source_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_type, source_id)
);
CREATE TRIGGER monitor_processed_append_only BEFORE UPDATE OR DELETE ON monitor_processed FOR EACH ROW EXECUTE FUNCTION reject_mutation();
-- One priced invocation-start fact per operation (D3). The units and configuration version are copied at the time the attempt BEGAN, so editing a price never reprices history.
CREATE TABLE usage_facts (
  fact_id uuid PRIMARY KEY, -- the execution attempt's ID
  request_id uuid NOT NULL REFERENCES action_requests (id),
  agent_id uuid NOT NULL REFERENCES agents (id),
  kind text NOT NULL CHECK (kind IN ('MODEL', 'TOOL')),
  units numeric(14, 4) NOT NULL CHECK (units >= 0),
  config_version integer NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (fact_id) REFERENCES execution_attempts (attempt_id)
);
CREATE INDEX usage_facts_by_agent_time ON usage_facts (agent_id, occurred_at);
CREATE TRIGGER usage_facts_append_only BEFORE UPDATE OR DELETE ON usage_facts FOR EACH ROW EXECUTE FUNCTION reject_mutation();
-- Restart-safe progress and honest "not evaluated" reporting (R18.15, D7).
CREATE TABLE monitor_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_scan_at timestamptz NOT NULL,
  gap_from timestamptz,
  gap_to timestamptz
);
CREATE TABLE monitor_check_status (
  check_id text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('EVALUATED', 'NOT_EVALUATED')),
  reason text,
  last_attempt_at timestamptz NOT NULL,
  last_evaluated_at timestamptz,
  config_version integer
);
-- Indexes the scans and the rolling windows use. Facts are read by time, never by seq.
CREATE INDEX decisions_by_time ON decisions (created_at);
CREATE INDEX execution_attempts_by_time ON execution_attempts (created_at);
CREATE INDEX draft_checks_by_time ON draft_checks (created_at);
CREATE INDEX audit_read_commits_by_time ON audit_events (ts) WHERE action = 'EXECUTION_COMMITTED';
-- Least privilege. The application role can append and, for the monitor's own state, update. It can change nothing else here.
GRANT SELECT, INSERT ON monitoring_config_versions, phrase_lists, alert_evidence, monitor_processed, usage_facts TO pgg_app;
GRANT SELECT, INSERT ON alerts TO pgg_app;
GRANT UPDATE (status, severity, last_config_version, observed_value, last_seen_at, evidence_count, status_changed_by, status_changed_at) ON alerts TO pgg_app;
GRANT SELECT, INSERT, UPDATE ON monitor_state, monitor_check_status TO pgg_app;
-- The read-only view role (D6, "Schema and operational boundaries"). The Dashboard, the audit search, the read API, the MCP tools and the monitor run their queries
-- under SET LOCAL ROLE pgg_view. That role has NO privilege on model_outputs or late_results, none on sessions, credential hashes, requester references,
-- Material Parameters or request digests. An import lint rule alone could be bypassed by raw SQL, so the database refuses it. pgg_app is NOINHERIT, so the
-- membership grants only the ability to switch to the narrower role; a transaction that never switches keeps today's privileges. Roles are cluster-wide and
-- shared with other databases, so the down migration revokes table privileges but never drops the role or its membership.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pgg_view') THEN
    CREATE ROLE pgg_view NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
GRANT pgg_view TO pgg_app;
GRANT USAGE ON SCHEMA pgg TO pgg_view;
GRANT SELECT ON system_state, agents, use_cases, use_case_owners, datasets, tools, models, vendors, use_case_assets, permissions, policy_rules, policy_versions,
  decisions, audit_events, execution_attempts, draft_checks, monitoring_config_versions, phrase_lists, alerts, alert_evidence, monitor_processed, usage_facts,
  monitor_state, monitor_check_status TO pgg_view;
GRANT SELECT (id, username, display_name, roles, active) ON accounts TO pgg_view;
GRANT SELECT (id, name, description, agent_id, vendor_id, status, version, owner_account_id, registered_by) ON integrations TO pgg_view;
GRANT SELECT (id, request_id, use_case_id, required_role, status, expires_at, created_at) ON approval_tasks TO pgg_view;
GRANT SELECT (id, environment_generation, integration_id, requester_account_id, agent_id, action_class, action_type, resource_type, resource_id, operation, status,
  previous_status, primary_reason_code, correlation_id, created_at, dispatched_at) ON action_requests TO pgg_view;
-- What the monitor and the status route may write: the same narrow set as the application role, and an Audit Event.
GRANT INSERT ON audit_events, alert_evidence, monitor_processed, usage_facts, alerts TO pgg_view;
GRANT UPDATE (status, severity, last_config_version, observed_value, last_seen_at, evidence_count, status_changed_by, status_changed_at) ON alerts TO pgg_view;
GRANT INSERT, UPDATE ON monitor_state, monitor_check_status TO pgg_view;
