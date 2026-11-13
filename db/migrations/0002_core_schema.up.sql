-- Core schema for slice S1 (task 2.2). All objects live in schema pgg (search_path is set by the migration runner).
-- Tables marked (G) are governance tables: they may only be written while the writer holds the EXCLUSIVE governance
-- advisory lock (key 5201). A statement-level trigger enforces this as defense in depth (design 3.2.3).

-- ---------------------------------------------------------------------------------------------------------------------
-- Environment
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE system_state ( -- (G)
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  environment_generation uuid NOT NULL,
  mode text NOT NULL DEFAULT 'NORMAL' CHECK (mode IN ('NORMAL', 'MAINTENANCE')),
  reset_phase text CHECK (reset_phase IN ('STARTED', 'QUIESCENT', 'EXPORTED', 'EXPORT_SKIPPED', 'TORN_DOWN', 'ABORTED')),
  digest_key_id text NOT NULL,
  entered_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Identity
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  roles text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  csrf_secret text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_account_idx ON sessions (account_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- Registry and policy (G)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE vendors ( -- (G)
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text NOT NULL,
  owner_account_id uuid NOT NULL REFERENCES accounts (id),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED'))
);

CREATE TABLE models ( -- (G)
  id uuid PRIMARY KEY,
  name text NOT NULL,
  version text NOT NULL,
  vendor_id uuid NOT NULL REFERENCES vendors (id),
  owner_account_id uuid NOT NULL REFERENCES accounts (id),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED')),
  UNIQUE (name, version)
);

CREATE TABLE use_cases ( -- (G)
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text NOT NULL,
  intended_purpose text NOT NULL,
  risk_tier text NOT NULL CHECK (risk_tier IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  deployment_environment text NOT NULL CHECK (deployment_environment IN ('DEV', 'STAGING', 'PRODUCTION')),
  status text NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED')),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE use_case_owners ( -- (G)
  use_case_id uuid NOT NULL REFERENCES use_cases (id),
  role text NOT NULL CHECK (role IN ('BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER')),
  account_id uuid NOT NULL REFERENCES accounts (id),
  PRIMARY KEY (use_case_id, role)
);

CREATE TABLE agents ( -- (G)
  id uuid PRIMARY KEY,
  name text NOT NULL,
  version text NOT NULL,
  description text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('DEV', 'STAGING', 'PRODUCTION')),
  approved_purpose text NOT NULL,
  use_case_id uuid NOT NULL REFERENCES use_cases (id), -- each agent has exactly one use case (R5.9)
  owner_account_id uuid NOT NULL REFERENCES accounts (id),
  status text NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED')),
  UNIQUE (name, environment)
);

CREATE TABLE integrations ( -- (G) the registered Supported Integration and its credential hash
  id uuid PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL,
  agent_id uuid NOT NULL REFERENCES agents (id),
  vendor_id uuid REFERENCES vendors (id),
  key_hash text NOT NULL UNIQUE, -- SHA-256 of the integration key; the key itself is never stored
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED'))
);

CREATE TABLE datasets ( -- (G)
  id uuid PRIMARY KEY,
  name text NOT NULL,
  version text NOT NULL,
  owner_account_id uuid NOT NULL REFERENCES accounts (id),
  classification text NOT NULL CHECK (classification IN ('PUBLIC', 'INTERNAL', 'SENSITIVE', 'RESTRICTED', 'PROHIBITED')),
  description text NOT NULL,
  source_system text NOT NULL,
  approved_purposes jsonb NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED')),
  fields jsonb NOT NULL, -- [{name, classification}]
  UNIQUE (name, version)
);

CREATE TABLE tools ( -- (G)
  id uuid PRIMARY KEY,
  name text NOT NULL,
  provider_vendor_id uuid NOT NULL REFERENCES vendors (id),
  operation text NOT NULL CHECK (operation IN ('READ', 'WRITE', 'EXTERNAL_COMMUNICATION', 'FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE')),
  risk_level text NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  owner_account_id uuid NOT NULL REFERENCES accounts (id),
  description text NOT NULL,
  version text NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED')),
  UNIQUE (name, version)
);

CREATE TABLE use_case_assets ( -- (G) links Datasets, Tools, Models and Integrations to a Use Case (R2.9)
  use_case_id uuid NOT NULL REFERENCES use_cases (id),
  asset_type text NOT NULL CHECK (asset_type IN ('DATASET', 'TOOL', 'MODEL', 'INTEGRATION')),
  asset_id uuid NOT NULL,
  PRIMARY KEY (use_case_id, asset_type, asset_id)
);

CREATE TABLE permissions ( -- (G)
  id uuid PRIMARY KEY,
  agent_id uuid NOT NULL REFERENCES agents (id),
  resource_type text NOT NULL CHECK (resource_type IN ('DATASET', 'TOOL')),
  resource_id uuid NOT NULL,
  resource_versions text[] NOT NULL,
  purpose text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('READ', 'WRITE', 'EXTERNAL_COMMUNICATION', 'FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE')),
  environment text NOT NULL CHECK (environment IN ('DEV', 'STAGING', 'PRODUCTION')),
  allowed_fields text[],
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  created_by uuid NOT NULL REFERENCES accounts (id),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  CHECK (valid_until > valid_from)
);
CREATE INDEX permissions_agent_idx ON permissions (agent_id, resource_type, resource_id);

CREATE TABLE policy_rules ( -- (G) exact identifier or whole-field "*" only (R30.1, R30.2)
  rule_id text PRIMARY KEY,
  revision integer NOT NULL CHECK (revision >= 1),
  scope_agent text NOT NULL,
  scope_use_case text NOT NULL,
  scope_purpose text NOT NULL,
  scope_resource text NOT NULL,
  scope_operation text NOT NULL,
  scope_environment text NOT NULL,
  enforcement jsonb NOT NULL,
  documentation text NOT NULL,
  CHECK (scope_agent = '*' OR scope_agent !~ '[*?\[\]{}|,]'),
  CHECK (scope_use_case = '*' OR scope_use_case !~ '[*?\[\]{}|,]'),
  CHECK (scope_purpose = '*' OR scope_purpose !~ '[*?\[\]{}|,]'),
  CHECK (scope_resource = '*' OR scope_resource !~ '[*?\[\]{}|,]'),
  CHECK (scope_operation = '*' OR scope_operation !~ '[*?\[\]{}|,]'),
  CHECK (scope_environment = '*' OR scope_environment !~ '[*?\[\]{}|,]')
);

CREATE TABLE policy_versions ( -- (G) the newest row is the Policy Version in effect
  version text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL
);

CREATE TABLE config_versions ( -- (G)
  version integer PRIMARY KEY,
  document_sha256 text NOT NULL,
  applied_by text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Requests, idempotency, decisions
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE action_requests (
  id uuid PRIMARY KEY,
  environment_generation uuid NOT NULL,
  integration_id uuid NOT NULL REFERENCES integrations (id),
  requester_account_id uuid REFERENCES accounts (id), -- null only for INCOMPLETE requests without a valid requester
  agent_id uuid NOT NULL REFERENCES agents (id),
  action_class text NOT NULL CHECK (action_class IN ('LOCAL_READ', 'LOCAL_WRITE', 'HOSTED')),
  action_type text NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  operation text NOT NULL,
  material_params jsonb NOT NULL,
  request_digest bytea NOT NULL,
  digest_key_id text NOT NULL,
  scope_values jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('INCOMPLETE', 'DENIED', 'AWAITING_APPROVAL', 'AUTHORIZED', 'BLOCKED_PENDING_REVIEW',
    'DISPATCHED', 'RESULT_RECORDED', 'EXECUTED', 'FAILED', 'OUTCOME_UNKNOWN', 'OUTPUT_WITHHELD', 'EXPIRED')),
  previous_status text,
  primary_reason_code text,
  correlation_id uuid NOT NULL, -- trace identifier only: not unique, never used for deduplication (R34.20)
  idempotency_key text NOT NULL,
  client_timestamp timestamptz,
  intake_attempt_id uuid NOT NULL UNIQUE, -- lets uncertain-commit reconciliation find this transaction (design 3.6)
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX action_requests_requester_idx ON action_requests (requester_account_id, created_at DESC);
CREATE INDEX action_requests_created_idx ON action_requests (created_at DESC);

CREATE TABLE idempotency_mappings (
  environment_generation uuid NOT NULL,
  integration_id uuid NOT NULL,
  requester_account_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{16,64}$'),
  request_id uuid NOT NULL UNIQUE REFERENCES action_requests (id) DEFERRABLE INITIALLY DEFERRED,
  request_digest bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment_generation, integration_id, requester_account_id, idempotency_key)
);

CREATE TABLE decisions (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES action_requests (id),
  kind text NOT NULL CHECK (kind IN ('INITIAL', 'REEVAL_COMMIT', 'REEVAL_APPLICABILITY', 'REEVAL_RELEASE')),
  decision text NOT NULL CHECK (decision IN ('ALLOW', 'DENY', 'REQUIRE_APPROVAL', 'UNKNOWN_OR_INCOMPLETE')),
  primary_code text,
  findings jsonb NOT NULL DEFAULT '[]',
  applicable_rule_set jsonb NOT NULL DEFAULT '[]',
  rule_scope_values jsonb,
  policy_version text NOT NULL,
  decided_by text NOT NULL CHECK (decided_by IN ('POLICY_ENGINE', 'HUMAN')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX decisions_one_initial ON decisions (request_id) WHERE kind = 'INITIAL';

CREATE TABLE requester_session_refs (
  ref_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  integration_id uuid NOT NULL REFERENCES integrations (id),
  environment_generation uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Audit (append-only under application and database controls; not tamper-proof against a privileged operator)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE audit_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  ts timestamptz NOT NULL DEFAULT now(),
  actor_id text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('AGENT', 'USER', 'SYSTEM')),
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  request_id uuid,
  decision text,
  reason_code text,
  findings jsonb,
  correlation_id uuid,
  policy_version text,
  payload_summary jsonb NOT NULL DEFAULT '{}',
  environment_generation uuid
);
CREATE INDEX audit_events_request_idx ON audit_events (request_id, seq);

-- ---------------------------------------------------------------------------------------------------------------------
-- Synthetic demonstration fixtures (every row is synthetic: R24.2)
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE support_tickets_demo (
  ticket_id text PRIMARY KEY,
  subject text NOT NULL,
  status text NOT NULL,
  summary text NOT NULL,
  customer_email text NOT NULL,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);
CREATE TABLE product_kb_demo (
  article_id text PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);
CREATE TABLE hr_records_demo (
  employee_id text PRIMARY KEY,
  department text NOT NULL,
  salary_band text NOT NULL,
  performance_notes text NOT NULL,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);
CREATE TABLE refund_requests_demo (
  refund_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE REFERENCES action_requests (id), -- second guard for at-most-once (R14.1)
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL,
  target_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic)
);
CREATE TABLE customer_messages_demo ( -- the Demonstration Outbox: nothing in it is ever sent (R28)
  message_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE REFERENCES action_requests (id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic),
  delivered boolean NOT NULL DEFAULT false CHECK (NOT delivered)
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------------------------------
-- Append-only audit and never-updated decisions (SQLSTATE PGG01).
CREATE FUNCTION reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP USING ERRCODE = 'PGG01';
END $$;

CREATE TRIGGER audit_events_append_only_rows BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER audit_events_append_only_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER decisions_never_modified BEFORE UPDATE OR DELETE ON decisions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER decisions_never_truncated BEFORE TRUNCATE ON decisions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_mutation();

-- Governance tables may only be written under the EXCLUSIVE governance advisory lock (SQLSTATE PGG02).
CREATE FUNCTION require_exclusive_governance_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_locks
    WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
      AND mode = 'ExclusiveLock' AND classid = 0 AND objid = 5201 AND objsubid = 1
  ) THEN
    RAISE EXCEPTION 'write to governance table % without the exclusive governance lock', TG_TABLE_NAME
      USING ERRCODE = 'PGG02';
  END IF;
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['system_state', 'vendors', 'models', 'use_cases', 'use_case_owners', 'agents', 'integrations',
    'datasets', 'tools', 'use_case_assets', 'permissions', 'policy_rules', 'policy_versions', 'config_versions']
  LOOP
    EXECUTE format(
      'CREATE TRIGGER gov_lock_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I
         FOR EACH STATEMENT EXECUTE FUNCTION require_exclusive_governance_lock()', t);
  END LOOP;
END $$;

-- Action Request: Material Parameters are immutable (R10.8) and status moves only along allowed transitions (design 4.1).
CREATE FUNCTION guard_request_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF NEW.material_params IS DISTINCT FROM OLD.material_params
     OR NEW.request_digest IS DISTINCT FROM OLD.request_digest
     OR NEW.digest_key_id IS DISTINCT FROM OLD.digest_key_id
     OR NEW.agent_id IS DISTINCT FROM OLD.agent_id
     OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
     OR NEW.requester_account_id IS DISTINCT FROM OLD.requester_account_id
     OR NEW.environment_generation IS DISTINCT FROM OLD.environment_generation
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.resource_id IS DISTINCT FROM OLD.resource_id
     OR NEW.operation IS DISTINCT FROM OLD.operation THEN
    RAISE EXCEPTION 'material parameters of an action request are immutable' USING ERRCODE = 'PGG03';
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  ok := CASE OLD.status
    WHEN 'AWAITING_APPROVAL' THEN NEW.status IN ('AUTHORIZED', 'DENIED', 'EXPIRED', 'BLOCKED_PENDING_REVIEW')
    WHEN 'AUTHORIZED' THEN NEW.status IN ('EXECUTED', 'DISPATCHED', 'DENIED', 'EXPIRED', 'FAILED', 'BLOCKED_PENDING_REVIEW')
    WHEN 'BLOCKED_PENDING_REVIEW' THEN NEW.status IN ('AWAITING_APPROVAL', 'AUTHORIZED', 'DENIED', 'EXPIRED')
    WHEN 'DISPATCHED' THEN NEW.status IN ('RESULT_RECORDED', 'FAILED', 'OUTCOME_UNKNOWN')
    WHEN 'RESULT_RECORDED' THEN NEW.status IN ('EXECUTED', 'OUTPUT_WITHHELD')
    ELSE false
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'illegal action request status transition % -> %', OLD.status, NEW.status USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER action_requests_guard BEFORE UPDATE ON action_requests
  FOR EACH ROW EXECUTE FUNCTION guard_request_update();
CREATE FUNCTION reject_request_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'action requests are never deleted' USING ERRCODE = 'PGG03';
END $$;
CREATE TRIGGER action_requests_no_delete BEFORE DELETE ON action_requests
  FOR EACH ROW EXECUTE FUNCTION reject_request_delete();

-- ---------------------------------------------------------------------------------------------------------------------
-- Least-privilege grants. The application role reads governance tables and cannot read hr_records_demo at all.
-- ---------------------------------------------------------------------------------------------------------------------
GRANT SELECT ON system_state, accounts, integrations, agents, use_cases, use_case_owners, datasets, tools, models, vendors,
  use_case_assets, permissions, policy_rules, policy_versions, config_versions,
  support_tickets_demo, product_kb_demo TO pgg_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO pgg_app;
GRANT SELECT, INSERT ON requester_session_refs TO pgg_app;
GRANT SELECT, INSERT, UPDATE ON action_requests TO pgg_app;
GRANT SELECT, INSERT ON idempotency_mappings, decisions, audit_events TO pgg_app; -- audit: INSERT and SELECT only

GRANT SELECT, INSERT, UPDATE ON system_state TO pgg_operator;
GRANT SELECT, INSERT ON accounts, integrations, agents, use_cases, use_case_owners, datasets, tools, models, vendors,
  use_case_assets, permissions, policy_rules, policy_versions, config_versions,
  support_tickets_demo, product_kb_demo, audit_events TO pgg_operator;
GRANT INSERT ON hr_records_demo TO pgg_operator; -- seeding only; no SELECT
