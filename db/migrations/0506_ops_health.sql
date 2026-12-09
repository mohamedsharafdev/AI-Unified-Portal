-- Up Migration
-- Platform health for monitoring: one row per signal, across all tenants, with no
-- tenant data (only counts and ages). Read by scripts/ops/health-check.mjs as app_ro,
-- which compares each value with its alert threshold. See docs/ops/monitoring.md.
CREATE OR REPLACE FUNCTION app.ops_health()
RETURNS TABLE (signal text, value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT 'outbox_unpublished', count(*)::numeric
    FROM app.outbox_event WHERE published_at IS NULL
  UNION ALL
  SELECT 'outbox_oldest_unpublished_seconds',
         coalesce(extract(epoch FROM now() - min(occurred_at)), 0)::numeric(12, 1)
    FROM app.outbox_event WHERE published_at IS NULL
  UNION ALL
  SELECT 'outbox_retrying', count(*)::numeric
    FROM app.outbox_event WHERE published_at IS NULL AND attempts >= 3
  UNION ALL
  SELECT 'audit_default_rows', count(*)::numeric FROM app.sys_audit_default
  UNION ALL
  SELECT 'audit_partition_months_ahead',
         coalesce(max((date_part('year', to_date(right(c.relname, 6), 'YYYYMM')) - date_part('year', now())) * 12
                      + date_part('month', to_date(right(c.relname, 6), 'YYYYMM')) - date_part('month', now())), -1)::numeric
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
   WHERE i.inhparent = 'app.sys_audit'::regclass AND c.relname ~ '_[0-9]{6}$'
  UNION ALL
  SELECT 'notifications_dead_24h', count(*)::numeric
    FROM app.notification_message WHERE status = 'dead' AND created_at > now() - interval '24 hours'
  UNION ALL
  SELECT 'notifications_queued_oldest_seconds',
         coalesce(extract(epoch FROM now() - min(available_at)), 0)::numeric(12, 1)
    FROM app.notification_message WHERE status IN ('queued', 'failed') AND available_at <= now()
  UNION ALL
  SELECT 'directory_sync_failed_24h', count(*)::numeric
    FROM app.directory_sync_run WHERE status = 'failed' AND started_at > now() - interval '24 hours'
  UNION ALL
  SELECT 'directory_sync_running_over_1h', count(*)::numeric
    FROM app.directory_sync_run WHERE status = 'running' AND started_at < now() - interval '1 hour'
  UNION ALL
  SELECT 'attachments_scanning_over_15m', count(*)::numeric
    FROM app.attachment WHERE status = 'scanning' AND deleted_at IS NULL AND updated_at < now() - interval '15 minutes'
  UNION ALL
  SELECT 'sla_overdue_requests', count(*)::numeric
    FROM app.task_sla WHERE state = 'running' AND scope = 'task' AND due_at < now()
$$;
REVOKE ALL ON FUNCTION app.ops_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ops_health() TO app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.ops_health();
