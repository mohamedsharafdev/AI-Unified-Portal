-- Database-level bootstrap. Run by the DBA connected to the application
-- database right after it was created with OWNER app_migrator. Idempotent.

DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO app_migrator', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_rw, app_worker, app_ro, app_audit', current_database());
END
$$;

-- Nobody but the migrator may create objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Untrusted extension: needs the DBA. The trusted ones (pg_trgm, btree_gist,
-- pgcrypto) are created by migrations as the database owner.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
