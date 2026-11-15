-- Refuses while any hosted attempt exists: down would destroy hosted evidence, and nothing is deleted to make it pass.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM execution_attempts WHERE kind = 'HOSTED') OR EXISTS (SELECT 1 FROM model_outputs) OR EXISTS (SELECT 1 FROM late_results) THEN
    RAISE EXCEPTION 'hosted attempt evidence exists; refusing to drop it';
  END IF;
END $$;
REVOKE ALL ON customer_messages_demo FROM pgg_app;
DROP TABLE IF EXISTS draft_checks, late_results, model_outputs, dispatch_leases CASCADE;
DROP INDEX IF EXISTS execution_attempts_one_outcome;
DROP INDEX IF EXISTS execution_attempts_one_dispatch;
ALTER TABLE execution_attempts DROP CONSTRAINT IF EXISTS execution_attempts_shape;
ALTER TABLE execution_attempts DROP CONSTRAINT IF EXISTS execution_attempts_dispatch_fk;
ALTER TABLE execution_attempts DROP CONSTRAINT IF EXISTS execution_attempts_attempt_request_key;
ALTER TABLE execution_attempts DROP COLUMN IF EXISTS dispatch_attempt_id;
