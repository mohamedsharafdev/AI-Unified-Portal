-- Up Migration
-- Automatic delegation during leave: an approved absence request delegates the
-- requester's approvals for its dates. The request that created a delegation is
-- kept, so a replayed event never creates a second one.

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.delegation
  ADD COLUMN source_task_id uuid,
  ADD CONSTRAINT delegation_source_task_fk FOREIGN KEY (tenant_id, source_task_id) REFERENCES app.task (tenant_id, id) ON DELETE SET NULL (source_task_id);
CREATE UNIQUE INDEX delegation_source_task_uk ON app.delegation (tenant_id, source_task_id) WHERE source_task_id IS NOT NULL;

-- The tenant's local day boundaries: the default business calendar's time zone, else UTC.
CREATE OR REPLACE FUNCTION app.tenant_timezone(p_tenant uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, app AS $$
  SELECT coalesce((SELECT timezone FROM app.business_calendar WHERE tenant_id = p_tenant AND is_default), 'UTC');
$$;
GRANT EXECUTE ON FUNCTION app.tenant_timezone(uuid) TO app_rw, app_worker, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.tenant_timezone(uuid);
DROP INDEX IF EXISTS app.delegation_source_task_uk;
ALTER TABLE app.delegation DROP CONSTRAINT IF EXISTS delegation_source_task_fk, DROP COLUMN IF EXISTS source_task_id;
