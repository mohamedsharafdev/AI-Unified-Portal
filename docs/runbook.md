# Runbook (Phase 0)

## Processes

| Process | Command | Role | Notes |
| --- | --- | --- | --- |
| API | `node dist/main.js` | `app_rw` | Stateless; scale horizontally |
| Worker | `node dist/worker.js` | `app_worker` | Outbox relay, event consumers, maintenance jobs; run 2+ for HA (claims use SKIP LOCKED) |

Configuration is read from environment variables and validated at start (`src/platform/shared/config/config.ts`). See `.env.example`.

## New environment

1. Create PostgreSQL 16 (managed or Patroni) with TLS. Note the admin connection.
2. Bootstrap roles and database (passwords from the secret store, never from Git):
   ```
   ADMIN_DATABASE_URL=... APP_DB_NAME=portal APP_MIGRATOR_PASSWORD=... APP_RW_PASSWORD=... \
   APP_WORKER_PASSWORD=... APP_RO_PASSWORD=... APP_AUDIT_PASSWORD=... npm run db:bootstrap
   ```
3. Run migrations as `app_migrator`: `DATABASE_URL=postgres://app_migrator:...@host/portal npm run db:migrate`.
4. Put PgBouncer in **transaction** mode in front of the API and workers. The app only uses `set_config(..., true)` (transaction scoped), so this is safe.
5. Start API and workers.

## Onboarding a tenant

Done by platform operations as `app_migrator` (the API cannot create tenants):

```sql
INSERT INTO app.tenant (slug, name) VALUES ('acme', 'Acme Ltd') RETURNING id;
INSERT INTO app.company (tenant_id, code, name) VALUES (:tenant, 'HQ', 'Acme HQ');
INSERT INTO app.tenant_idp (tenant_id, issuer, audience, jwks_uri)
VALUES (:tenant, 'https://login.microsoftonline.com/<entra-tenant-id>/v2.0', 'api://<app-id>',
        'https://login.microsoftonline.com/<entra-tenant-id>/discovery/v2.0/keys');
```

Users, groups and memberships arrive through SCIM / group sync (Phase 2).

## Migrations

- Each file in `db/migrations` has an `-- Up Migration` and a `-- Down Migration` section and runs in one transaction with `lock_timeout = 5s`.
- Zero-downtime pattern for changes on large tables: add nullable column, deploy code that writes it, backfill in batches, add constraint `NOT VALID`, then `VALIDATE CONSTRAINT`, then make it required.
- CI proves every migration applies, rolls back and re-applies to an identical schema (`scripts/check-reversible.mjs`).
- Roll back one step: `DATABASE_URL=... npm run db:rollback`.

## Outbox and events

- Lag: `SELECT count(*), min(occurred_at) FROM app.outbox_event WHERE published_at IS NULL;` Alert when the oldest unpublished event is older than 1 minute.
- Stuck events: rows with high `attempts` and a `last_error`. Fix the cause; they retry automatically with backoff.
- Consumer failures stay in the BullMQ failed set (`removeOnFail: false`); retry them from the queue after a fix. Consumers are idempotent, so retries are safe.

## Audit

- Partitions are created three months ahead by the daily `audit-partitions` job. Alert if `app.sys_audit_default` has any rows.
- Retention (minimum 7 years): detach the oldest monthly partition, export it to archive storage, then drop it. Owner-only operation; record it in the change log.

## Revocation

User and group changes apply within `PRINCIPAL_CACHE_TTL_SECONDS` (default 60 s) per API instance, after group sync has written them.

## Timeouts

| Role | statement_timeout | lock_timeout | idle_in_transaction |
| --- | --- | --- | --- |
| app_rw | 15 s | 5 s | 30 s |
| app_worker | 60 s | 5 s | 60 s |
| app_ro | 120 s | default | 60 s |
