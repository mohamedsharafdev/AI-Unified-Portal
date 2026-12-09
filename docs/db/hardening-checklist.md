# DB hardening checklist

Status legend: **Done** (enforced and tested), **Ops** (environment setting, verified in the runbook), **Open** (planned, with phase).

| Area | Item | Status | Evidence |
| --- | --- | --- | --- |
| Roles | Runtime roles are not superuser, have no BYPASSRLS, CREATEDB, CREATEROLE | Done | `test/db/roles.test.ts` |
| Roles | Runtime roles cannot run DDL in `app` or `public` | Done | `test/db/roles.test.ts` |
| Roles | Objects owned by `app_migrator`; runtime roles never own tables | Done | migrations run as `app_migrator` |
| Roles | No function in `app` executable by PUBLIC (SECURITY DEFINER safety) | Done | role-wide default privilege + test |
| Roles | SECURITY DEFINER functions pin `search_path` | Done | every definer function has `SET search_path` |
| Roles | No volatile function with a SET clause claims PARALLEL SAFE | Done | `test/db/roles.test.ts` |
| Roles | Per-role `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout` | Done | `db/bootstrap/roles.sql` |
| Roles | `app_ro` and `app_audit` default to read-only transactions | Done | `db/bootstrap/roles.sql` |
| Roles | Functions called inside RLS policies or hot queries carry no SET clause, so the planner can inline them | Done | `app.task_is_late()`, `app.uuid_v7()` (0108); `test/db/roles.test.ts` |
| Roles | Public SECURITY DEFINER functions return only what an anonymous page needs (branding, logo, tenant for a verified host, whether a host is taken) | Done | migration 0505; granted to `app_rw` only, no PUBLIC |
| Roles | Tenant-wide reads by admins run read-only on the worker pool (`readTenantWide`, `SET LOCAL transaction_read_only`) | Done | `DatabaseService.readTenantWide`, `test/modules/insights.test.ts` |
| Roles | Activity log exposes only allowlisted tables and summary keys, and only to people admins and tenant-wide auditors | Done | `app.user_activity` (0504), `test/modules/insights.test.ts` |
| Input | Uploaded logos checked by their bytes (PNG, JPEG, WebP signatures), 256 KB at most, served with `nosniff` and a sandbox CSP | Done | `TenantSettingsService.setLogo`, `test/engines/tenant-settings.test.ts` |
| Input | Custom domains need a DNS TXT proof before they resolve to a tenant; one tenant per host (unique index) | Done | `TenantSettingsService.verifyDomain`, migration 0505 |
| RLS | RLS enabled on every tenant-owned table, with tenant isolation on every policy | Done | `test/db/rls-catalogue.test.ts` (catalogue-wide, fails on any new table without it) |
| RLS | Tables without RLS are only global lookups (read-only to runtime roles) and function-only tables (no runtime grants); partitions not directly accessible | Done | `test/db/rls-catalogue.test.ts` |
| RLS | SECURITY DEFINER search returns exactly what RLS allows | Done | `test/db/search-visibility.test.ts` |
| RLS | Policies are index-friendly at 1M rows (no per-row function calls) | Done | `docs/db/explain-baselines.md`, `npm run perf:explain` |
| RLS | Tenant isolation is a RESTRICTIVE policy (cannot be widened) | Done | `test/db/rls.test.ts` |
| RLS | Missing context fails closed (no rows) | Done | `test/db/rls.test.ts` |
| RLS | Context set with `set_config(..., true)` only (PgBouncer transaction mode safe) | Done | `DatabaseService.applyContext` |
| RLS | Tenant comes from the verified token issuer, never from a header | Done | `TokenVerifierService`, e2e test |
| Integrity | Composite tenant FKs on every reference | Done | migrations |
| Integrity | Class consistency (composite FK + CHECK + deferred trigger) | Done | `test/db/class-consistency.test.ts` |
| Integrity | Hierarchy: no self-parent, no cycles (incl. concurrent), depth ≤ 10 | Done | `test/db/hierarchy.test.ts` |
| Integrity | Every FK has an explicit ON DELETE rule | Done | migrations |
| Integrity | Numbers unique and gap-free, never `MAX()+1` | Done | `test/db/numbering.test.ts` |
| Audit | `sys_audit` append-only (no grants, row and TRUNCATE triggers) | Done | `test/db/audit.test.ts` |
| Audit | Read audit available (`app.audit_read`) | Done | `test/db/audit.test.ts` |
| Audit | Monthly partitions created ahead by a daily job | Done | `MaintenanceService` |
| Attachments | Only the worker role sets a scan verdict; verdicts are final; downloads read-audited | Done | `test/engines/attachment.test.ts` |
| Definitions | Published definitions frozen; maker-checker enforced by CHECK | Done | `test/engines/catalog-task.test.ts`, `test/engines/approval.test.ts` |
| Audit | Optional hash chain | Deferred | decision (Phase 5): not built; partitions are append-only through triggers and no runtime role can write `sys_audit` directly. Revisit if an auditor requires tamper evidence beyond that |
| Network | TLS `verify-full` enforced in production config | Done | `loadConfig()` refuses anything else |
| Network | PgBouncer in transaction mode | Ops | runbook |
| Secrets | No credentials in Git; secret scanning in CI | Done | gitleaks job |
| Ops | `pg_stat_statements` installed | Done | bootstrap |
| Ops | Logical backup restores and is usable (migrations, row counts, RLS, grants, policies) | Done | `scripts/ops/backup-restore-drill.sh`, [result](../ops/backup-restore.md) on 1.2M tasks |
| Ops | WAL archiving + PITR | Ops | provider or pgBackRest; targets in [backup-restore.md](../ops/backup-restore.md) |
| Ops | No orphan rows (every FK satisfied) | Done | `scripts/ops/check-foreign-keys.sql`; the drill fails on any |
| Ops | Platform health signals and alert thresholds | Done | `app.ops_health()` (app_ro only), `scripts/ops/health-check.mjs`, `test/db/ops-health.test.ts`, [monitoring.md](../ops/monitoring.md) |
| Ops | Patroni HA (or managed HA) | Ops | choice of the hosting environment; the app needs only one writer endpoint through PgBouncer |
| Ops | Autovacuum tuning for high-churn tables | Done | migration 0507 (`task`, `task_sla`, `task_search`, `outbox_event`, `idempotency_key`, `notification_message`) |
| Encryption | Field encryption for CTS confidential content | Open (Phase 7) | |
