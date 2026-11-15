-- S5 repair of D3: a DURABLE invocation start, priced in the same transaction that records it.
-- One row per execution attempt that began: a local attempt in its own short transaction (T_start) before the commit point, a hosted attempt in the reservation transaction beside
-- the DISPATCHED row. `start_id` IS the execution attempt's ID, so every attempt row of that attempt (COMMITTED, ROLLED_BACK, DISPATCHED) references this same start. The units and the
-- configuration version are read under the shared governance lock in that same transaction, so an edit (which takes the exclusive lock) lands entirely before or after the start
-- and the price is never inferred from timestamps afterwards.
CREATE TABLE usage_starts (
  start_id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES action_requests (id),
  agent_id uuid NOT NULL REFERENCES agents (id),
  kind text NOT NULL CHECK (kind IN ('MODEL', 'TOOL')),
  units numeric(14, 4) NOT NULL CHECK (units >= 0),
  config_version integer NOT NULL REFERENCES monitoring_config_versions (version),
  started_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_starts_by_time ON usage_starts (started_at);
CREATE INDEX usage_starts_by_request ON usage_starts (request_id);
CREATE TRIGGER usage_starts_append_only BEFORE UPDATE OR DELETE ON usage_starts FOR EACH ROW EXECUTE FUNCTION reject_mutation();
-- The attempt row references its start. Rows written before this migration (and test fixtures) have none, and the monitor keeps counting those from the attempt row.
ALTER TABLE execution_attempts ADD COLUMN start_id uuid REFERENCES usage_starts (start_id);
ALTER TABLE execution_attempts ADD CONSTRAINT execution_attempts_start_is_attempt CHECK (start_id IS NULL OR start_id = attempt_id);
-- A start whose attempt never wrote a terminal row (T_close failed, the process died) has no execution_attempts row, so a usage fact can no longer require one.
ALTER TABLE usage_facts DROP CONSTRAINT usage_facts_fact_id_fkey;
-- Least privilege: the application role appends (it records starts) and reads. Nothing can change or delete a start. The monitor's view role only reads them.
GRANT SELECT, INSERT ON usage_starts TO pgg_app;
GRANT SELECT ON usage_starts TO pgg_view;
