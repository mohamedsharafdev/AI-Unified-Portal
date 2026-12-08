-- Up Migration
-- Foundation: application schema, extensions, UUID v7, request-context helpers,
-- generic row triggers and default privileges.

SET LOCAL lock_timeout = '5s';

CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO app_rw, app_worker, app_ro, app_audit;

-- Trusted extensions: created by the database owner (app_migrator).
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

-- Functions are executable by PUBLIC by default. Every function the migrator
-- creates must be granted explicitly, which matters for SECURITY DEFINER
-- functions. This has to be the role-wide default: a per-schema default can
-- only add privileges, never remove the built-in PUBLIC grant.
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- UUID v7 (RFC 9562): 48-bit Unix ms timestamp + random bits. Time ordered, so
-- B-tree inserts stay at the right edge and ids can later serve as partition keys.
CREATE OR REPLACE FUNCTION app.uuid_v7() RETURNS uuid
LANGUAGE sql VOLATILE PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(uuid_send(gen_random_uuid())
                PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
                FROM 1 FOR 6),
        52, 1),
      53, 1),
    'hex')::uuid;
$$;

-- Request context. The API sets these with SET LOCAL inside each request
-- transaction (PgBouncer transaction mode compatible). Missing values read as
-- NULL or an empty array, so RLS fails closed.
CREATE OR REPLACE FUNCTION app.ctx_tenant() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app.ctx_user() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app.ctx_companies() RETURNS uuid[]
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT coalesce(nullif(current_setting('app.company_ids', true), '')::uuid[], '{}'::uuid[]);
$$;

CREATE OR REPLACE FUNCTION app.ctx_groups() RETURNS uuid[]
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT coalesce(nullif(current_setting('app.group_ids', true), '')::uuid[], '{}'::uuid[]);
$$;

CREATE OR REPLACE FUNCTION app.ctx_roles() RETURNS text[]
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT coalesce(nullif(current_setting('app.roles', true), '')::text[], '{}'::text[]);
$$;

CREATE OR REPLACE FUNCTION app.ctx_has_role(p_role text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT p_role = ANY (app.ctx_roles());
$$;

CREATE OR REPLACE FUNCTION app.ctx_request_id() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT nullif(current_setting('app.request_id', true), '');
$$;

GRANT EXECUTE ON FUNCTION app.uuid_v7(), app.ctx_tenant(), app.ctx_user(), app.ctx_companies(),
  app.ctx_groups(), app.ctx_roles(), app.ctx_has_role(text), app.ctx_request_id()
  TO app_rw, app_worker, app_ro, app_audit;

-- Timestamps are owned by the database, in UTC timestamptz. Clients cannot set them.
CREATE OR REPLACE FUNCTION app.tg_timestamps() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.updated_at := NEW.created_at;
  ELSE
    NEW.created_at := OLD.created_at;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END
$$;

-- Optimistic locking: callers update with WHERE version = :expected; the
-- trigger always increments, so a client cannot keep a stale version.
CREATE OR REPLACE FUNCTION app.tg_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$$;

-- Generic: reject UPDATE of the columns named in TG_ARGV.
CREATE OR REPLACE FUNCTION app.tg_immutable_columns() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  col text;
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF o -> col IS DISTINCT FROM n -> col THEN
      RAISE EXCEPTION 'column %.% is immutable', TG_TABLE_NAME, col
        USING ERRCODE = '23514', CONSTRAINT = TG_TABLE_NAME || '_' || col || '_immutable';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;

-- Down Migration
DROP FUNCTION IF EXISTS app.tg_immutable_columns();
DROP FUNCTION IF EXISTS app.tg_version();
DROP FUNCTION IF EXISTS app.tg_timestamps();
DROP FUNCTION IF EXISTS app.ctx_request_id();
DROP FUNCTION IF EXISTS app.ctx_has_role(text);
DROP FUNCTION IF EXISTS app.ctx_roles();
DROP FUNCTION IF EXISTS app.ctx_groups();
DROP FUNCTION IF EXISTS app.ctx_companies();
DROP FUNCTION IF EXISTS app.ctx_user();
DROP FUNCTION IF EXISTS app.ctx_tenant();
DROP FUNCTION IF EXISTS app.uuid_v7();
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
DROP SCHEMA IF EXISTS app;
