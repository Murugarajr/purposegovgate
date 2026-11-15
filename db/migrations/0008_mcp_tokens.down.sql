-- Refuses while any token was ever issued: down would destroy the record of who could read what, and when.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM mcp_tokens) THEN
    RAISE EXCEPTION 'MCP token records exist; refusing to drop them';
  END IF;
END $$;
DROP TABLE IF EXISTS mcp_tokens CASCADE;
DROP FUNCTION IF EXISTS guard_mcp_token_update();
