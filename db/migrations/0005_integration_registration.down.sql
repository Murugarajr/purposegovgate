-- Refuses (NOT NULL violation) while any integration has no credential hash. Retire and keep such rows deliberately; they are not deleted here.
REVOKE UPDATE (key_hash) ON integrations FROM pgg_operator;
REVOKE UPDATE (status) ON integrations FROM pgg_app;
REVOKE INSERT (id, name, description, agent_id, vendor_id, version, owner_account_id, registered_by, status) ON integrations FROM pgg_app;
ALTER TABLE integrations ALTER COLUMN key_hash SET NOT NULL;
ALTER TABLE integrations DROP CONSTRAINT IF EXISTS integrations_registered_metadata_complete;
ALTER TABLE integrations DROP COLUMN IF EXISTS registered_by, DROP COLUMN IF EXISTS owner_account_id, DROP COLUMN IF EXISTS version;
