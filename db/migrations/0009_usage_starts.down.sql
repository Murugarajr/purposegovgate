-- Refuses while any invocation start exists: down would destroy the durable record of what began and at what price. Nothing is deleted to make it pass.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM usage_starts) OR EXISTS (SELECT 1 FROM execution_attempts WHERE start_id IS NOT NULL) THEN
    RAISE EXCEPTION 'invocation start evidence exists; refusing to drop it';
  END IF;
END $$;
ALTER TABLE execution_attempts DROP CONSTRAINT IF EXISTS execution_attempts_start_is_attempt;
ALTER TABLE execution_attempts DROP COLUMN IF EXISTS start_id;
REVOKE ALL ON usage_starts FROM pgg_app, pgg_view;
DROP TABLE IF EXISTS usage_starts CASCADE;
-- Every remaining fact was copied from an attempt row, so the original reference holds again.
ALTER TABLE usage_facts ADD CONSTRAINT usage_facts_fact_id_fkey FOREIGN KEY (fact_id) REFERENCES execution_attempts (attempt_id);
