# Monitoring and alerts

## Liveness

`GET /api/v1/health` (public, no data) answers 200 when the API can reach PostgreSQL and Redis, 503 otherwise. Use it for the load balancer and the container's liveness probe. Alert when it fails for 2 minutes on every instance.

## Platform signals

`app.ops_health()` (migration 0506) returns one number per signal, across all tenants, with no tenant data. Only `app_ro` may call it. `scripts/ops/health-check.mjs` reads it, compares each value with its thresholds and exits 0 (ok), 1 (warning) or 2 (critical):

```
MONITOR_DATABASE_URL=postgres://app_ro:...@host/portal node scripts/ops/health-check.mjs          # one line per signal
MONITOR_DATABASE_URL=... node scripts/ops/health-check.mjs --json   # one JSON line, for log-based alerts
MONITOR_DATABASE_URL=... node scripts/ops/health-check.mjs --prom   # Prometheus text, for the textfile collector
```

Run it every minute from cron or the monitoring agent. The query takes about 10 ms on the demo database and about 100 ms on 1.2M tasks.

| Signal | Warning | Critical | What it means and what to do |
| --- | ---: | ---: | --- |
| `outbox_oldest_unpublished_seconds` | 60 | 300 | Events are not leaving the outbox: workers are down or Redis is unreachable. Check the worker logs and `GET /health`. Nothing is lost; events publish when workers recover. |
| `outbox_retrying` | 1 | 50 | Events that failed to publish 3+ times. Read `last_error` on those rows (runbook, Outbox and events). |
| `audit_default_rows` | 1 | 1 | Audit rows landed in the default partition: the monthly partition job did not run. Run the `audit-partitions` maintenance job, then move the rows (runbook, Audit). |
| `audit_partition_months_ahead` | 1 or less | 0 or less | Months of audit partitions left. The daily job keeps 3. |
| `notifications_dead_24h` | 1 | 20 | Messages given up after 5 tries. Check SMTP or the Teams webhook; the Studio dashboard lists them with the error. |
| `notifications_queued_oldest_seconds` | 300 | 1800 | Delivery is behind or stopped: the worker's delivery poller or the mail server. |
| `directory_sync_failed_24h` | 1 | 3 | Entra ID sync failing: secret expired, consent revoked, Graph throttling. The dashboard shows the error per tenant. |
| `directory_sync_running_over_1h` | 1 | 1 | A sync run is stuck (worker killed mid-run). The next scheduled run starts anyway; investigate the worker. |
| `attachments_scanning_over_15m` | 1 | 10 | ClamAV unreachable. Files stay unavailable until scanned; check `clamd`. |
| `outbox_unpublished`, `sla_overdue_requests` | | | Information only: graph them. A rising overdue count is a business signal for the tenant's admin dashboard, not a page. |

## PostgreSQL

Watch these from the provider's metrics or `pg_stat_*` (the `pg_monitor` role):

- Connections used against `max_connections` and PgBouncer pool waits. Alert at 80%.
- Replication lag of the standby. Alert above 30 s.
- Long transactions: `pg_stat_activity` where `xact_start` is older than 5 minutes. Runtime roles have `idle_in_transaction_session_timeout`, so this is usually the migrator or a manual session.
- Dead rows and last autovacuum on `task`, `task_sla`, `outbox_event`, `notification_message`, `idempotency_key` (tuned in migration 0507).
- Slow statements: `pg_stat_statements` ordered by `mean_exec_time`. Compare with [explain-baselines.md](../db/explain-baselines.md).
- Disk: alert at 75% of the volume, and on WAL archive failures.

## Application logs

API and worker log through the NestJS logger to standard output (text lines with a level). The `X-Request-Id` header set by the load balancer is carried into the database context and the audit rows, so a request can be traced from the edge to its changes. Alert on a rate of 5xx above 1% over 5 minutes at the load balancer, and on any `ERROR` line from the worker (failed consumer jobs stay in BullMQ's failed set until retried). Structured JSON logs are a Phase 6 candidate if the log platform needs them.
