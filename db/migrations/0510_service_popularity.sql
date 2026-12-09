-- Up Migration
-- Which service a request was raised from, on the request itself (set by the platform when it
-- creates a request from the catalog), so the portal can show the most requested services.
ALTER TABLE app.task
  ADD COLUMN service_id uuid,
  ADD CONSTRAINT task_service_fk FOREIGN KEY (tenant_id, service_id) REFERENCES app.service (tenant_id, id) ON DELETE RESTRICT;

UPDATE app.task t SET service_id = c.service_id
  FROM app.workflow_case c
 WHERE c.tenant_id = t.tenant_id AND c.id = t.id AND t.service_id IS NULL;

CREATE INDEX task_service_created_idx ON app.task (tenant_id, service_id, created_at) WHERE service_id IS NOT NULL AND number IS NOT NULL;

-- Tenant-wide usage per service: requests sent in the last p_days, in the p_days before that, and
-- the median hours from sending to closing for those closed in the last 90 days. Counts only, never
-- rows: anyone may see how popular a service is, not whose requests they are.
CREATE OR REPLACE FUNCTION app.service_popularity(p_days integer)
RETURNS TABLE (service_id uuid, recent bigint, previous bigint, median_hours numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT t.service_id,
         count(*) FILTER (WHERE t.created_at >= now() - make_interval(days => p_days)),
         count(*) FILTER (WHERE t.created_at < now() - make_interval(days => p_days)),
         round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM t.closed_at - t.created_at) / 3600)
                FILTER (WHERE t.closed_at IS NOT NULL AND t.closed_at >= now() - interval '90 days'))::numeric, 1)
    FROM app.task t
   WHERE t.tenant_id = app.ctx_tenant()
     AND t.service_id IS NOT NULL AND t.number IS NOT NULL AND t.deleted_at IS NULL
     AND t.created_at >= now() - make_interval(days => least(greatest(p_days, 1), 365) * 2)
   GROUP BY t.service_id;
$$;
REVOKE ALL ON FUNCTION app.service_popularity(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.service_popularity(integer) TO app_rw;

-- Down Migration
DROP FUNCTION IF EXISTS app.service_popularity(integer);
DROP INDEX IF EXISTS app.task_service_created_idx;
ALTER TABLE app.task DROP COLUMN service_id;
