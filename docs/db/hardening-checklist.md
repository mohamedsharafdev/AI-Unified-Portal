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
| Audit | Optional hash chain | Open (Phase 5) | decision: not needed until an auditor asks; partitions are immutable |
| Network | TLS `verify-full` enforced in production config | Done | `loadConfig()` refuses anything else |
| Network | PgBouncer in transaction mode | Ops | runbook |
| Secrets | No credentials in Git; secret scanning in CI | Done | gitleaks job |
| Ops | `pg_stat_statements` installed | Done | bootstrap |
| Ops | WAL archiving + PITR with a tested restore | Open (Phase 5) | restore drill |
| Ops | Patroni HA (or managed HA) | Open (Phase 5) | |
| Ops | Autovacuum tuning for `task`, `outbox_event`, `idempotency_key` | Open (Phase 5) | after load test |
| Encryption | Field encryption for CTS confidential content | Open (Phase 7) | |
