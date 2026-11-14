-- R2.3: application registration of an Integration, and credential issuance by the operator only.
-- Version and owner are required by R2.3 but the original table (and the seed) never carried them. They are added as nullable columns:
-- an operator-seeded row keeps NULL until an authorised person records the real values (nothing is invented or copied from the Agent).
-- Rows registered through the application (registered_by IS NOT NULL) must carry complete metadata; the database enforces that.
ALTER TABLE integrations
  ADD COLUMN version text CHECK (version IS NULL OR length(btrim(version)) > 0),
  ADD COLUMN owner_account_id uuid REFERENCES accounts (id),
  ADD COLUMN registered_by uuid REFERENCES accounts (id);
ALTER TABLE integrations ADD CONSTRAINT integrations_registered_metadata_complete
  CHECK (registered_by IS NULL OR (version IS NOT NULL AND owner_account_id IS NOT NULL AND vendor_id IS NOT NULL));
-- Metadata registration alone must not make an integration authenticatable: no credential until the operator issues one.
ALTER TABLE integrations ALTER COLUMN key_hash DROP NOT NULL;
-- Least privilege. The application role may register metadata and retire, and can never write a credential hash.
-- The operator role may set or clear the credential hash and nothing else.
GRANT INSERT (id, name, description, agent_id, vendor_id, version, owner_account_id, registered_by, status) ON integrations TO pgg_app;
GRANT UPDATE (status) ON integrations TO pgg_app;
GRANT UPDATE (key_hash) ON integrations TO pgg_operator;
