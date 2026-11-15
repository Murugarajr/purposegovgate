-- S4: hosted model operations. Nothing here is a governance table, so none of it needs the exclusive governance lock.
-- Hosted attempt history stays APPEND-ONLY. The dispatch row (kind HOSTED, outcome DISPATCHED) carries the durable dispatch attempt ID.
-- Each terminal outcome (SUCCEEDED, PROVIDER_FAILED, UNKNOWN) is a NEW row that references that ID. Earlier rows are never changed.
ALTER TABLE execution_attempts ADD COLUMN dispatch_attempt_id uuid;
ALTER TABLE execution_attempts ADD CONSTRAINT execution_attempts_attempt_request_key UNIQUE (attempt_id, request_id);
ALTER TABLE execution_attempts ADD CONSTRAINT execution_attempts_dispatch_fk
  FOREIGN KEY (dispatch_attempt_id, request_id) REFERENCES execution_attempts (attempt_id, request_id);
ALTER TABLE execution_attempts ADD CONSTRAINT execution_attempts_shape CHECK (
  (kind = 'LOCAL' AND dispatch_attempt_id IS NULL AND outcome IN ('COMMITTED', 'ROLLED_BACK'))
  OR (kind = 'HOSTED' AND outcome = 'DISPATCHED' AND dispatch_attempt_id IS NULL)
  OR (kind = 'HOSTED' AND outcome IN ('SUCCEEDED', 'PROVIDER_FAILED', 'UNKNOWN') AND dispatch_attempt_id IS NOT NULL));
-- At most one dispatch per Action Request (R32.4). A duplicate dispatch row cannot exist, whatever code path tried to write it.
CREATE UNIQUE INDEX execution_attempts_one_dispatch ON execution_attempts (request_id) WHERE kind = 'HOSTED' AND outcome = 'DISPATCHED';
-- At most one terminal outcome per dispatch attempt: result recording is idempotent, and a result and an unknown outcome cannot both exist.
CREATE UNIQUE INDEX execution_attempts_one_outcome ON execution_attempts (dispatch_attempt_id) WHERE dispatch_attempt_id IS NOT NULL;
CREATE TABLE dispatch_leases (
  request_id uuid PRIMARY KEY REFERENCES action_requests (id),
  dispatch_attempt_id uuid NOT NULL UNIQUE,
  owner_process text NOT NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  FOREIGN KEY (dispatch_attempt_id, request_id) REFERENCES execution_attempts (attempt_id, request_id)
);
-- The stored output is protected: never exported, never in an audit event, never read by anything but the release path (R32.15).
CREATE TABLE model_outputs (
  request_id uuid PRIMARY KEY REFERENCES action_requests (id),
  dispatch_attempt_id uuid NOT NULL UNIQUE,
  output text NOT NULL,
  output_sha256 text NOT NULL CHECK (output_sha256 ~ '^[0-9a-f]{64}$'),
  stored_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (dispatch_attempt_id, request_id) REFERENCES execution_attempts (attempt_id, request_id)
);
-- Evidence only, never releasable. It holds sanitized metadata, never the late output (R32.9).
CREATE TABLE late_results (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES action_requests (id),
  dispatch_attempt_id uuid NOT NULL UNIQUE,
  received_at timestamptz NOT NULL,
  summary jsonb NOT NULL,
  FOREIGN KEY (dispatch_attempt_id, request_id) REFERENCES execution_attempts (attempt_id, request_id)
);
CREATE TABLE draft_checks (
  request_id uuid PRIMARY KEY REFERENCES action_requests (id),
  dispatch_attempt_id uuid NOT NULL UNIQUE,
  output_length integer NOT NULL,
  length_ok boolean NOT NULL,
  phrase_matches jsonb NOT NULL,
  phrase_list_version text NOT NULL,
  template_version text NOT NULL,
  failing boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (dispatch_attempt_id, request_id) REFERENCES execution_attempts (attempt_id, request_id)
);
CREATE TRIGGER model_outputs_append_only BEFORE UPDATE OR DELETE ON model_outputs FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER late_results_append_only BEFORE UPDATE OR DELETE ON late_results FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER draft_checks_append_only BEFORE UPDATE OR DELETE ON draft_checks FOR EACH ROW EXECUTE FUNCTION reject_mutation();
-- Least privilege. The application role cannot update or delete anything but the lease release marker.
GRANT SELECT, INSERT ON dispatch_leases, model_outputs, late_results, draft_checks TO pgg_app;
GRANT UPDATE (released_at, heartbeat_at) ON dispatch_leases TO pgg_app;
GRANT SELECT, INSERT ON customer_messages_demo TO pgg_app; -- the Demonstration Outbox (R28). No UPDATE and no DELETE.
