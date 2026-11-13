-- Slice S2: approval tasks, approvals, execution attempts and operation receipts (tasks 10.1, 11.1).
-- None of these is a (G) governance table. They change inside T_decide, T_commit and T_close under their own row locks.

CREATE TABLE approval_tasks (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE REFERENCES action_requests (id),
  use_case_id uuid NOT NULL REFERENCES use_cases (id),
  required_role text NOT NULL CHECK (required_role IN ('BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER')),
  request_digest bytea NOT NULL, -- the Request Digest this task is bound to (R12.1, R12.21)
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'INVALIDATED')),
  invalidation_reason text,
  expires_at timestamptz NOT NULL,
  decided_by uuid REFERENCES accounts (id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX approval_tasks_pending_idx ON approval_tasks (status, expires_at);

CREATE TABLE approvals (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL UNIQUE REFERENCES approval_tasks (id),
  request_id uuid NOT NULL UNIQUE REFERENCES action_requests (id),
  request_digest bytea NOT NULL,
  approver_account_id uuid NOT NULL REFERENCES accounts (id),
  approver_role text NOT NULL CHECK (approver_role IN ('BUSINESS_OWNER', 'DATA_OWNER', 'SECURITY_OWNER', 'LEGAL_OWNER')),
  policy_version text NOT NULL,
  applicable_rule_set jsonb NOT NULL DEFAULT '[]',
  has_comment boolean NOT NULL DEFAULT false, -- the comment text itself is not stored in evidence tables (free text)
  status text NOT NULL DEFAULT 'APPROVED' CHECK (status IN ('APPROVED', 'CONSUMED', 'EXPIRED', 'INVALIDATED')),
  invalidation_reason text CHECK (invalidation_reason IN
    ('APPLICABLE_POLICY_CHANGE', 'SUSPENSION', 'LIFECYCLE', 'OWNER_CHANGE', 'REVIEWER', 'REVALIDATION_FAILED',
     'DETERMINISTIC_FAILURE', 'REQUEST_CLOSED')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE execution_attempts (
  attempt_id uuid PRIMARY KEY, -- written inside the commit-point transaction, so a lookup proves it committed (design 3.6)
  request_id uuid NOT NULL REFERENCES action_requests (id),
  kind text NOT NULL CHECK (kind IN ('LOCAL', 'HOSTED')),
  outcome text NOT NULL CHECK (outcome IN ('COMMITTED', 'ROLLED_BACK', 'DISPATCHED', 'SUCCEEDED', 'PROVIDER_FAILED', 'UNKNOWN')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX execution_attempts_one_commit ON execution_attempts (request_id) WHERE kind = 'LOCAL' AND outcome = 'COMMITTED';

CREATE TABLE operation_receipts (
  request_id uuid PRIMARY KEY REFERENCES action_requests (id),
  outcome_reference text NOT NULL,
  operation_type text NOT NULL,
  completed_at timestamptz NOT NULL,
  completion_status text NOT NULL,
  target_ref text -- the authorized synthetic target identifier, for example TCK-1042. No amount, currency or customer data.
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------------------------------
-- R12.13: an approver is never the Requester of the request (SQLSTATE PGG03).
CREATE FUNCTION guard_approval_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE requester uuid;
BEGIN
  SELECT requester_account_id INTO requester FROM action_requests WHERE id = NEW.request_id;
  IF requester IS NOT NULL AND requester = NEW.approver_account_id THEN
    RAISE EXCEPTION 'the requester cannot approve their own request' USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approvals_not_requester BEFORE INSERT ON approvals FOR EACH ROW EXECUTE FUNCTION guard_approval_insert();

-- Approval Task: PENDING moves to exactly one terminal state, and the bound fields never change (R12.21, design 4.2).
CREATE FUNCTION guard_task_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.request_id IS DISTINCT FROM OLD.request_id OR NEW.request_digest IS DISTINCT FROM OLD.request_digest
     OR NEW.use_case_id IS DISTINCT FROM OLD.use_case_id OR NEW.required_role IS DISTINCT FROM OLD.required_role
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'bound fields of an approval task are immutable' USING ERRCODE = 'PGG03';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'illegal approval task transition % -> %', OLD.status, NEW.status USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_tasks_guard BEFORE UPDATE ON approval_tasks FOR EACH ROW EXECUTE FUNCTION guard_task_update();

-- Approval: APPROVED moves to CONSUMED, EXPIRED or INVALIDATED, all terminal, and never back (design 4.3).
CREATE FUNCTION guard_approval_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.request_id IS DISTINCT FROM OLD.request_id OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.request_digest IS DISTINCT FROM OLD.request_digest OR NEW.approver_account_id IS DISTINCT FROM OLD.approver_account_id
     OR NEW.approver_role IS DISTINCT FROM OLD.approver_role OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'bound fields of an approval are immutable' USING ERRCODE = 'PGG03';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'illegal approval transition % -> %', OLD.status, NEW.status USING ERRCODE = 'PGG03';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approvals_guard BEFORE UPDATE ON approvals FOR EACH ROW EXECUTE FUNCTION guard_approval_update();

-- Attempts and receipts are append-only.
CREATE TRIGGER execution_attempts_append_only BEFORE UPDATE OR DELETE ON execution_attempts FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER operation_receipts_append_only BEFORE UPDATE OR DELETE ON operation_receipts FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- ---------------------------------------------------------------------------------------------------------------------
-- Least-privilege grants. No DELETE anywhere, and UPDATE only on the columns that legitimately change.
-- ---------------------------------------------------------------------------------------------------------------------
GRANT SELECT, INSERT ON approval_tasks, approvals, execution_attempts, operation_receipts TO pgg_app;
GRANT UPDATE (status, invalidation_reason, decided_by, decided_at) ON approval_tasks TO pgg_app;
GRANT UPDATE (status, invalidation_reason, consumed_at) ON approvals TO pgg_app;
GRANT SELECT, INSERT ON refund_requests_demo TO pgg_app; -- the one local write the S2 demo performs; no UPDATE or DELETE
