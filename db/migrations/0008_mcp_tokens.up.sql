-- S5 task 23: read-only MCP tokens (R22, design 2.6). The plaintext token is created and shown only by the operator command line. Only its SHA-256 is stored.
CREATE TABLE mcp_tokens (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  display_prefix text NOT NULL CHECK (char_length(display_prefix) = 8),
  scopes text[] NOT NULL CHECK (
    cardinality(scopes) BETWEEN 1 AND 6
    AND scopes <@ ARRAY['read:agents', 'read:scope', 'read:approvals', 'read:audit', 'read:alerts', 'read:explain']::text[]
  ),
  created_by_operator text NOT NULL CHECK (btrim(created_by_operator) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by_operator text,
  revoke_reason text,
  last_used_at timestamptz,
  -- Default 7 days, maximum 30 days: enforced by the database, whatever the caller asks for.
  CONSTRAINT mcp_tokens_lifetime CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days'),
  CONSTRAINT mcp_tokens_revocation_complete CHECK ((revoked_at IS NULL) = (revoked_by_operator IS NULL))
);
CREATE INDEX mcp_tokens_by_account ON mcp_tokens (account_id);
-- A token can be revoked once and never un-revoked. Only the revocation fields and the last-used time can ever change. A token is never deleted.
CREATE FUNCTION guard_mcp_token_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.display_prefix IS DISTINCT FROM OLD.display_prefix OR NEW.scopes IS DISTINCT FROM OLD.scopes OR NEW.created_by_operator IS DISTINCT FROM OLD.created_by_operator
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'an issued MCP token is immutable except for revocation and last use' USING ERRCODE = 'PGG01';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by_operator IS DISTINCT FROM OLD.revoked_by_operator OR NEW.revoke_reason IS DISTINCT FROM OLD.revoke_reason) THEN
    RAISE EXCEPTION 'a revoked MCP token stays revoked' USING ERRCODE = 'PGG01';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mcp_tokens_guard BEFORE UPDATE ON mcp_tokens FOR EACH ROW EXECUTE FUNCTION guard_mcp_token_update();
CREATE TRIGGER mcp_tokens_no_delete BEFORE DELETE ON mcp_tokens FOR EACH ROW EXECUTE FUNCTION reject_row_delete();
-- Least privilege. The operator issues and revokes. The application can look a token up by its hash and record its last use, and can read no other column:
-- not who issued it, and no token is ever created, revoked or returned by the web application or the read API.
GRANT SELECT, INSERT ON mcp_tokens TO pgg_operator;
GRANT UPDATE (revoked_at, revoked_by_operator, revoke_reason) ON mcp_tokens TO pgg_operator;
GRANT SELECT (id, account_id, token_hash, scopes, expires_at, revoked_at, display_prefix, last_used_at) ON mcp_tokens TO pgg_app;
GRANT UPDATE (last_used_at) ON mcp_tokens TO pgg_app;
