-- Cluster-level bootstrap. Run once per environment by a DBA (superuser, or
-- rds_superuser / azure_pg_admin on managed PostgreSQL). Idempotent.
--
-- Inputs (set with set_config before running, never stored in Git):
--   bootstrap.db_name, bootstrap.migrator_password, bootstrap.rw_password,
--   bootstrap.ro_password, bootstrap.audit_password, bootstrap.worker_password
--
-- Roles
--   app_migrator  owns every object; runs migrations; DDL; not used at runtime.
--   app_rw        API runtime: DML only, no DDL, subject to RLS.
--   app_worker    async workers: DML plus outbox/queue functions, subject to RLS.
--   app_ro        read-only reporting, subject to RLS.
--   app_audit     reads sys_audit only.
-- None of them is superuser, none has BYPASSRLS, CREATEDB or CREATEROLE.

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('app_migrator', current_setting('bootstrap.migrator_password')),
      ('app_rw',       current_setting('bootstrap.rw_password')),
      ('app_worker',   current_setting('bootstrap.worker_password')),
      ('app_ro',       current_setting('bootstrap.ro_password')),
      ('app_audit',    current_setting('bootstrap.audit_password'))
    ) AS v(role_name, pwd)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role_name) THEN
      EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
                     r.role_name, r.pwd);
    ELSE
      EXECUTE format('ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
                     r.role_name, r.pwd);
    END IF;
  END LOOP;
END
$$;

-- Runtime guard rails. The API pool uses short timeouts; workers get a little more room.
ALTER ROLE app_rw     SET statement_timeout = '15s';
ALTER ROLE app_rw     SET lock_timeout = '5s';
ALTER ROLE app_rw     SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE app_worker SET statement_timeout = '60s';
ALTER ROLE app_worker SET lock_timeout = '5s';
ALTER ROLE app_worker SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE app_ro     SET statement_timeout = '120s';
ALTER ROLE app_ro     SET default_transaction_read_only = on;
ALTER ROLE app_ro     SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE app_audit  SET default_transaction_read_only = on;
ALTER ROLE app_audit  SET statement_timeout = '120s';
ALTER ROLE app_migrator SET lock_timeout = '5s';
ALTER ROLE app_migrator SET statement_timeout = '0';
