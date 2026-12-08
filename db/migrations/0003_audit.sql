-- Up Migration
-- sys_audit: append-only, partitioned monthly on occurred_at.
--   * No role is granted UPDATE, DELETE or TRUNCATE.
--   * Row triggers block UPDATE and DELETE even for the table owner.
--   * A statement trigger blocks TRUNCATE.
--   * Retention is enforced by detaching and archiving whole monthly partitions,
--     an owner-only operation run by the retention runbook (minimum 7 years).
-- Writes happen only through SECURITY DEFINER functions (app.tg_audit, app.audit_read),
-- so runtime roles hold no privilege on the table at all.

SET LOCAL lock_timeout = '5s';

CREATE TABLE app.sys_audit (
  id              uuid        NOT NULL DEFAULT app.uuid_v7(),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  -- NULL only for platform-level rows (the tenant table itself).
  tenant_id       uuid,
  -- NULL when the change ran without a user context (migration, DBA session).
  actor_id        uuid,
  action          text        NOT NULL,
  table_name      text        NOT NULL,
  row_pk          jsonb       NOT NULL,
  -- old_data is NULL for insert/read; new_data is NULL for delete/read.
  old_data        jsonb,
  new_data        jsonb,
  -- NULL unless action = 'update'.
  changed_fields  text[],
  tx_id           xid8        NOT NULL DEFAULT pg_current_xact_id(),
  db_user         text        NOT NULL DEFAULT current_user,
  -- NULL when no API request is in scope.
  request_id      text,
  CONSTRAINT sys_audit_pkey PRIMARY KEY (occurred_at, id),
  CONSTRAINT sys_audit_action_ck CHECK (action IN ('insert', 'update', 'delete', 'read'))
) PARTITION BY RANGE (occurred_at);

-- Rows outside every monthly partition land here instead of failing the
-- business transaction. Monitoring alerts when it is not empty.
CREATE TABLE app.sys_audit_default PARTITION OF app.sys_audit DEFAULT;

CREATE INDEX sys_audit_row_idx ON app.sys_audit (tenant_id, table_name, (row_pk ->> 'id'), occurred_at);
CREATE INDEX sys_audit_actor_idx ON app.sys_audit (tenant_id, actor_id, occurred_at) WHERE actor_id IS NOT NULL;

-- Creates monthly partitions from the current month up to p_months_ahead.
-- Called by this migration and by the maintenance worker every day.
CREATE OR REPLACE FUNCTION app.audit_ensure_partitions(p_months_ahead integer DEFAULT 3) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  m        date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  created  integer := 0;
  pname    text;
  i        integer;
BEGIN
  FOR i IN 0..p_months_ahead LOOP
    pname := 'sys_audit_' || to_char(m + make_interval(months => i), 'YYYYMM');
    IF to_regclass('app.' || pname) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE app.%I PARTITION OF app.sys_audit FOR VALUES FROM (%L) TO (%L)',
        pname,
        (m + make_interval(months => i))::timestamp AT TIME ZONE 'UTC',
        (m + make_interval(months => i + 1))::timestamp AT TIME ZONE 'UTC');
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END
$$;
SELECT app.audit_ensure_partitions(3);

CREATE OR REPLACE FUNCTION app.tg_audit_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'sys_audit is append-only (% blocked)', TG_OP
    USING ERRCODE = '42501';
END
$$;

CREATE TRIGGER sys_audit_no_update BEFORE UPDATE ON app.sys_audit
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_immutable();
CREATE TRIGGER sys_audit_no_delete BEFORE DELETE ON app.sys_audit
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_immutable();
CREATE TRIGGER sys_audit_no_truncate BEFORE TRUNCATE ON app.sys_audit
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_immutable();

REVOKE ALL ON app.sys_audit FROM PUBLIC;
GRANT SELECT ON app.sys_audit TO app_audit;

ALTER TABLE app.sys_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY sys_audit_auditor_read ON app.sys_audit FOR SELECT TO app_audit
  USING (tenant_id = (SELECT app.ctx_tenant()) OR (SELECT app.ctx_has_role('platform.auditor')));

-- Generic change-audit trigger. TG_ARGV lists the primary-key columns.
-- SECURITY DEFINER: runtime roles cannot write sys_audit directly.
CREATE OR REPLACE FUNCTION app.tg_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  o        jsonb;
  n        jsonb;
  src      jsonb;
  pk       jsonb := '{}'::jsonb;
  col      text;
  changed  text[];
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN o := to_jsonb(OLD); END IF;
  IF TG_OP IN ('UPDATE', 'INSERT') THEN n := to_jsonb(NEW); END IF;
  src := coalesce(n, o);
  FOREACH col IN ARRAY TG_ARGV LOOP
    pk := pk || jsonb_build_object(col, src -> col);
  END LOOP;

  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(k ORDER BY k) INTO changed
    FROM jsonb_object_keys(n) AS k
    WHERE k NOT IN ('updated_at', 'version') AND (o -> k) IS DISTINCT FROM (n -> k);
    IF changed IS NULL THEN
      RETURN NULL; -- no business change
    END IF;
  END IF;

  INSERT INTO app.sys_audit (tenant_id, actor_id, action, table_name, row_pk, old_data, new_data, changed_fields, request_id)
  VALUES (
    CASE WHEN TG_TABLE_NAME = 'tenant' THEN (src ->> 'id')::uuid ELSE (src ->> 'tenant_id')::uuid END,
    app.ctx_user(),
    lower(TG_OP),
    TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
    pk, o, n, changed,
    app.ctx_request_id());
  RETURN NULL;
END
$$;

-- Read audit (used for confidential items, e.g. CTS). Records who read which row.
CREATE OR REPLACE FUNCTION app.audit_read(p_table text, p_row_pk jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF app.ctx_tenant() IS NULL OR app.ctx_user() IS NULL THEN
    RAISE EXCEPTION 'read audit requires tenant and user context' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.sys_audit (tenant_id, actor_id, action, table_name, row_pk, request_id)
  VALUES (app.ctx_tenant(), app.ctx_user(), 'read', p_table, p_row_pk, app.ctx_request_id());
END
$$;

GRANT EXECUTE ON FUNCTION app.audit_read(text, jsonb) TO app_rw, app_worker;
GRANT EXECUTE ON FUNCTION app.audit_ensure_partitions(integer) TO app_worker;

-- Audit the identity and tenancy tables created in 0002.
CREATE TRIGGER tenant_audit AFTER INSERT OR UPDATE OR DELETE ON app.tenant
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('id');
CREATE TRIGGER company_audit AFTER INSERT OR UPDATE OR DELETE ON app.company
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');
CREATE TRIGGER app_user_audit AFTER INSERT OR UPDATE OR DELETE ON app.app_user
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');
CREATE TRIGGER app_group_audit AFTER INSERT OR UPDATE OR DELETE ON app.app_group
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit('tenant_id', 'id');

-- Down Migration
DROP TRIGGER IF EXISTS app_group_audit ON app.app_group;
DROP TRIGGER IF EXISTS app_user_audit ON app.app_user;
DROP TRIGGER IF EXISTS company_audit ON app.company;
DROP TRIGGER IF EXISTS tenant_audit ON app.tenant;
DROP FUNCTION IF EXISTS app.audit_read(text, jsonb);
DROP FUNCTION IF EXISTS app.tg_audit();
-- Dropping the audit table is the only way down; it requires the owner and is
-- refused by the TRUNCATE/DELETE triggers only for row operations.
DROP TABLE IF EXISTS app.sys_audit;
DROP FUNCTION IF EXISTS app.tg_audit_immutable();
DROP FUNCTION IF EXISTS app.audit_ensure_partitions(integer);
