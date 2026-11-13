-- Least-privilege roles (task 2.1, design 3.2.2, 3.2.5, 7.1).
-- The owner role (the cluster superuser created by initdb or the container) runs migrations only.
-- Roles are cluster-wide, so this is idempotent across the dev, test and e2e databases.
-- Passwords are applied by the migration runner from environment variables, never from SQL files.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pgg_app') THEN
    CREATE ROLE pgg_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pgg_operator') THEN
    CREATE ROLE pgg_operator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;

-- Governed transactions run at READ COMMITTED, and a stalled transaction can't hold the governance lock forever.
ALTER ROLE pgg_app SET search_path = pgg;
ALTER ROLE pgg_app SET default_transaction_isolation = 'read committed';
ALTER ROLE pgg_app SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE pgg_operator SET search_path = pgg;
ALTER ROLE pgg_operator SET default_transaction_isolation = 'read committed';
ALTER ROLE pgg_operator SET idle_in_transaction_session_timeout = '10s';

REVOKE ALL ON SCHEMA pgg FROM PUBLIC;
GRANT USAGE ON SCHEMA pgg TO pgg_app, pgg_operator;
