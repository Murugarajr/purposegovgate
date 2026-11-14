-- S3: governance mutation paths. Tables marked (G) are written only under the exclusive governance lock (design 3.2.3).
-- ---------------------------------------------------------------------------------------------------------------------
-- config_versions.document: the governance document (never secrets, never transport metadata). Rows that predate S3 only
-- have a hash; their document cannot be reconstructed, so that absence is stated explicitly instead of invented.
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE config_versions
  ADD COLUMN document jsonb,
  ADD COLUMN document_absent_reason text NOT NULL DEFAULT 'PRE_S3_HASH_ONLY';
ALTER TABLE config_versions ALTER COLUMN document_absent_reason DROP DEFAULT;
ALTER TABLE config_versions ALTER COLUMN document_absent_reason DROP NOT NULL;
ALTER TABLE config_versions ADD CONSTRAINT config_versions_document_xor
  CHECK ((document IS NULL) = (document_absent_reason IS NOT NULL));

-- ---------------------------------------------------------------------------------------------------------------------
-- Suspensions (R27). A human decision only; the row is the record of who, why and when.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE suspensions ( -- (G)
  suspension_id uuid PRIMARY KEY,
  target_type text NOT NULL CHECK (target_type IN ('AGENT', 'ACTION_CATEGORY')),
  agent_id uuid REFERENCES agents (id),
  use_case_id uuid REFERENCES use_cases (id),
  operation text CHECK (operation IN ('READ', 'WRITE', 'EXTERNAL_COMMUNICATION', 'FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  suspended_by uuid NOT NULL REFERENCES accounts (id),
  suspended_at timestamptz NOT NULL,
  resumed_by uuid REFERENCES accounts (id),
  resumed_at timestamptz,
  resume_reason text,
  CHECK (
    (target_type = 'AGENT' AND agent_id IS NOT NULL AND use_case_id IS NULL AND operation IS NULL)
    OR (target_type = 'ACTION_CATEGORY' AND agent_id IS NULL AND use_case_id IS NOT NULL AND operation IS NOT NULL)
  ),
  CHECK (
    (resumed_at IS NULL AND resumed_by IS NULL AND resume_reason IS NULL)
    OR (resumed_at IS NOT NULL AND resumed_by IS NOT NULL AND length(btrim(resume_reason)) > 0)
  )
);
CREATE UNIQUE INDEX suspensions_one_open_agent ON suspensions (agent_id) WHERE resumed_at IS NULL AND target_type = 'AGENT';
CREATE UNIQUE INDEX suspensions_one_open_category ON suspensions (use_case_id, operation) WHERE resumed_at IS NULL AND target_type = 'ACTION_CATEGORY';
CREATE FUNCTION guard_suspension_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.suspension_id IS DISTINCT FROM OLD.suspension_id OR NEW.target_type IS DISTINCT FROM OLD.target_type
     OR NEW.agent_id IS DISTINCT FROM OLD.agent_id OR NEW.use_case_id IS DISTINCT FROM OLD.use_case_id
     OR NEW.operation IS DISTINCT FROM OLD.operation OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.suspended_by IS DISTINCT FROM OLD.suspended_by OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at THEN
    RAISE EXCEPTION 'a suspension record is immutable except for its resumption' USING ERRCODE = 'PGG03';
  END IF;
  IF OLD.resumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'a suspension can be resumed only once' USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suspensions_guard BEFORE UPDATE ON suspensions FOR EACH ROW EXECUTE FUNCTION guard_suspension_update();
CREATE FUNCTION reject_row_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'PGG03';
END $$;
CREATE TRIGGER suspensions_no_delete BEFORE DELETE ON suspensions FOR EACH ROW EXECUTE FUNCTION reject_row_delete();

-- A Suspension Request has no enforcement effect (R27.11), so it is not a governance table and is written under shared L1.
CREATE TABLE suspension_requests (
  id uuid PRIMARY KEY,
  target_type text NOT NULL CHECK (target_type IN ('AGENT', 'ACTION_CATEGORY')),
  agent_id uuid REFERENCES agents (id),
  use_case_id uuid NOT NULL REFERENCES use_cases (id),
  operation text CHECK (operation IN ('READ', 'WRITE', 'EXTERNAL_COMMUNICATION', 'FINANCIAL', 'DEPLOYMENT', 'DESTRUCTIVE')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  requested_by uuid NOT NULL REFERENCES accounts (id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'APPLIED', 'DECLINED', 'WITHDRAWN')),
  decided_by uuid REFERENCES accounts (id),
  decided_at timestamptz,
  applied_suspension_id uuid REFERENCES suspensions (suspension_id),
  CHECK (
    (target_type = 'AGENT' AND agent_id IS NOT NULL AND operation IS NULL)
    OR (target_type = 'ACTION_CATEGORY' AND agent_id IS NULL AND operation IS NOT NULL)
  )
);
CREATE INDEX suspension_requests_open_idx ON suspension_requests (status, requested_at);
CREATE FUNCTION guard_suspension_request_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.target_type IS DISTINCT FROM OLD.target_type OR NEW.agent_id IS DISTINCT FROM OLD.agent_id
     OR NEW.use_case_id IS DISTINCT FROM OLD.use_case_id OR NEW.operation IS DISTINCT FROM OLD.operation
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at THEN
    RAISE EXCEPTION 'a suspension request is immutable except for its decision' USING ERRCODE = 'PGG03';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'OPEN' THEN
    RAISE EXCEPTION 'a decided suspension request cannot change again' USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suspension_requests_guard BEFORE UPDATE ON suspension_requests FOR EACH ROW EXECUTE FUNCTION guard_suspension_request_update();
CREATE TRIGGER suspension_requests_no_delete BEFORE DELETE ON suspension_requests FOR EACH ROW EXECUTE FUNCTION reject_row_delete();

-- ---------------------------------------------------------------------------------------------------------------------
-- Risk-tier downgrade proposals (design 4.7). The only two-person governance edit in the MVP.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE risk_tier_proposals ( -- (G)
  id uuid PRIMARY KEY,
  use_case_id uuid NOT NULL REFERENCES use_cases (id),
  from_tier text NOT NULL CHECK (from_tier = 'CRITICAL'),
  to_tier text NOT NULL CHECK (to_tier IN ('LOW', 'MEDIUM', 'HIGH')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  base_revision integer NOT NULL CHECK (base_revision >= 1),
  proposed_record jsonb NOT NULL,
  proposed_change_digest bytea NOT NULL CHECK (length(proposed_change_digest) = 32),
  proposed_by_account uuid NOT NULL REFERENCES accounts (id),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED_APPLIED', 'REJECTED', 'EXPIRED', 'STALE')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  decided_by_account uuid REFERENCES accounts (id),
  decided_at timestamptz
);
CREATE UNIQUE INDEX risk_tier_proposals_one_pending ON risk_tier_proposals (use_case_id) WHERE status = 'PENDING';
CREATE FUNCTION guard_proposal_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.use_case_id IS DISTINCT FROM OLD.use_case_id OR NEW.from_tier IS DISTINCT FROM OLD.from_tier
     OR NEW.to_tier IS DISTINCT FROM OLD.to_tier OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.base_revision IS DISTINCT FROM OLD.base_revision
     OR NEW.proposed_record IS DISTINCT FROM OLD.proposed_record OR NEW.proposed_change_digest IS DISTINCT FROM OLD.proposed_change_digest
     OR NEW.proposed_by_account IS DISTINCT FROM OLD.proposed_by_account OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'the bound fields of a risk-tier proposal are immutable' USING ERRCODE = 'PGG03';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'a decided risk-tier proposal cannot change again' USING ERRCODE = 'PGG03';
  END IF;
  IF NEW.status = 'APPROVED_APPLIED' AND NEW.decided_by_account = NEW.proposed_by_account THEN
    RAISE EXCEPTION 'a proposal cannot be approved by its proposer' USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER risk_tier_proposals_guard BEFORE UPDATE ON risk_tier_proposals FOR EACH ROW EXECUTE FUNCTION guard_proposal_update();
CREATE TRIGGER risk_tier_proposals_no_delete BEFORE DELETE ON risk_tier_proposals FOR EACH ROW EXECUTE FUNCTION reject_row_delete();

-- The same protocol trigger as every other governance table (migration 0002).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suspensions', 'risk_tier_proposals'] LOOP
    EXECUTE format(
      'CREATE TRIGGER gov_lock_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I
         FOR EACH STATEMENT EXECUTE FUNCTION require_exclusive_governance_lock()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Minimum column-level grants for the application role. Until now it could only read governance tables. Every write here is
-- still refused by the exclusive-lock trigger unless the transaction holds exclusive L1. No integration key column, no
-- account column, no system_state and no audit_events privilege beyond INSERT/SELECT is granted.
-- ---------------------------------------------------------------------------------------------------------------------
GRANT SELECT, INSERT ON suspensions, risk_tier_proposals, suspension_requests TO pgg_app;
GRANT UPDATE (resumed_by, resumed_at, resume_reason) ON suspensions TO pgg_app;
GRANT UPDATE (status, decided_by_account, decided_at) ON risk_tier_proposals TO pgg_app;
GRANT UPDATE (status, decided_by, decided_at, applied_suspension_id) ON suspension_requests TO pgg_app;

GRANT INSERT ON vendors, models, use_cases, use_case_owners, agents, datasets, tools, use_case_assets, permissions, policy_rules,
  policy_versions, config_versions TO pgg_app;
GRANT UPDATE (name, description, owner_account_id, status) ON vendors TO pgg_app;
GRANT UPDATE (name, version, vendor_id, owner_account_id, description, status) ON models TO pgg_app;
GRANT UPDATE (name, description, intended_purpose, risk_tier, deployment_environment, status, version) ON use_cases TO pgg_app;
GRANT UPDATE (account_id) ON use_case_owners TO pgg_app;
GRANT DELETE ON use_case_owners, use_case_assets, policy_rules TO pgg_app;
GRANT UPDATE (name, version, description, environment, approved_purpose, use_case_id, owner_account_id, status) ON agents TO pgg_app;
GRANT UPDATE (name, version, owner_account_id, classification, description, source_system, approved_purposes, status, fields) ON datasets TO pgg_app;
GRANT UPDATE (name, provider_vendor_id, operation, risk_level, owner_account_id, description, version, status) ON tools TO pgg_app;
GRANT UPDATE (resource_versions, purpose, operation, environment, allowed_fields, valid_from, valid_until, status) ON permissions TO pgg_app;
GRANT UPDATE (revision, scope_agent, scope_use_case, scope_purpose, scope_resource, scope_operation, scope_environment, enforcement, documentation)
  ON policy_rules TO pgg_app;
