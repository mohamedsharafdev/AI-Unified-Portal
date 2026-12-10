# Runbook

## Processes

| Process | Command | Role | Notes |
| --- | --- | --- | --- |
| API | `node dist/main.js` | `app_rw` | Stateless; scale horizontally |
| Worker | `node dist/worker.js` | `app_worker` | Outbox relay, event consumers (approval, SLA, notification planner, attachment scanner), SLA scanner, notification delivery, maintenance jobs; run 2+ for HA (claims use SKIP LOCKED) |
| LibreOffice | `soffice` on the worker's machine (`DOCUMENTS_PDF_CONVERTER`) | | Makes the PDF of each generated Word document, headless, one temporary profile per conversion. Install `libreoffice-writer-nogui` and Arabic fonts (`fonts-noto-core`). Without it documents are offered as Word only, and the worker logs `PDF not made` |
| ClamAV | `clamd` on `CLAMD_HOST:CLAMD_PORT` | | Required by the attachment scanner; keep signatures updated (freshclam) |
| Object storage | S3 API (`S3_*` settings) | | Bucket private, versioning on, lifecycle rule deleting `quarantine/` after 30 days |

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

## Phase 1 engines

- **SLA:** the scanner runs every `SLA_SCAN_INTERVAL_MS` in every worker (SKIP LOCKED, safe in parallel). Each tenant needs one default business calendar before timers start; tasks of classes without a matrix rule get no task timer.
- **Notifications:** SMTP is configured with `SMTP_URL` and `SMTP_FROM`. Messages are retried 5 times with backoff, then marked `dead`. To resend, set the row back to `queued` (worker role). `skipped` means no adapter for that channel yet.
- **Attachments:** a file stuck in `scanning` means clamd was unreachable; the job retries. Infected files stay in `quarantine/<key>` for investigation. Raise `ATTACHMENT_LINK_TTL_SECONDS` only with security approval.
- **Search backfill:** migration 0107 backfills `task_search` in one statement. On a large existing database, run the backfill in batches of 50,000 tasks before deploying instead (one statement on 1.2M rows took about 45 s and holds locks).
- **Volume check:** `psql -v tasks=1000000 -v noise=200000 -f scripts/perf/seed.sql <scratch db>` then `TEST_DB_NAME=<scratch db> npm run perf:explain` regenerates `docs/db/explain-baselines.md`; it fails if any baseline query exceeds 100 ms.

## Phase 2 portal

### Serving the web app

- `web/` is a static single-page app (`cd web && npm ci && npm run build` writes `web/dist/`). Serve it from the same origin as the API, with `/api/` proxied to the API and every other path falling back to `index.html`.
- Headers on `index.html`: `Cache-Control: no-cache`, a strict `Content-Security-Policy` (`default-src 'self'; connect-src 'self' https://login.microsoftonline.com; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`. Hashed files under `assets/` can be cached for a year.
- **Object storage CORS:** attachments download through short-lived pre-signed links, so the bucket must allow `GET` from the portal origin (and only that origin). Without it, downloads fail in the browser while the API looks healthy.

### Sign-in for a tenant

1. In the tenant's Entra ID, register a single-page application with redirect URI `https://<portal host>/auth/callback`, expose the API scope (for example `api://unified-portal/access_as_user`), and emit the `groups` claim.
2. Set `tenant_idp.portal_client_id` and `portal_scope` for the tenant (as `app_migrator`). The portal reads them from `GET /api/v1/public/login-config?tenant=<slug>`.
3. With `jit_provisioning` on (default), users are created at first sign-in in `jit_company_id`, and their IdP groups are synced at every sign-in. Users that were deactivated are never re-activated by sign-in.

### Portal locally

PostgreSQL 16 and Redis must be running. Then:

```
ADMIN_DATABASE_URL=postgres://postgres:...@localhost:5432/postgres REDIS_URL=redis://localhost:6379/3 \
  scripts/dev/portal-stack.sh
```

It creates the test IdP certificate, bootstraps and migrates `portal_dev`, seeds the demo tenant (three bilingual services, the people in `web/e2e/support/users.json`), and starts the test IdP (https://localhost:8443), API, worker and the web app on http://localhost:5173/?tenant=demo. Sign in by choosing a person on the test IdP page. Logs are in `.tmp/stack/`; stop with `kill $(cat .tmp/stack/*.pid)`.

The test IdP and the demo seed are for development and CI only. Never deploy them.

### Browser gate test

With the stack running: `cd web && npx playwright test` (desktop and phone, English and Arabic, axe accessibility checks on every screen). Tokens live in memory only, so a reload signs in again; tests move between screens inside the app instead of loading URLs.

## Phase 3 and 4: Studio and Case Workflow

- **Studio roles** (admin, designer, publisher, auditor) are design-time only and always end on a date. Grant the first tenant-wide Studio admin as `app_migrator` (`INSERT INTO app.studio_role_assignment ...`); after that, admins grant roles in the Studio.
- **Changes go through review.** A change request holds draft versions; a publisher other than its author publishes it (maker-checker in the database). Packages exported from one environment (`APP_ENVIRONMENT`) import into another as a new change request, never straight into production.
- **Definitions in Git:** `definitions/case-workflow/*.json` are Studio packages. Load them into a tenant through the Studio import, not with SQL, so they are validated and reviewed.

## Phase 5: people, notifications, dashboard, settings

### Directory sync (Entra ID)

1. Register one multi-tenant app for the portal with Microsoft Graph application permissions `User.Read.All` and `GroupMember.Read.All`. Put its id and secret in `DIRECTORY_CLIENT_ID` and `DIRECTORY_CLIENT_SECRET` (secret store; rotate before expiry, the dashboard shows failing syncs).
2. Each customer's Entra admin grants consent to that app in their tenant.
3. Set `tenant_idp.directory_url = 'https://graph.microsoft.com/v1.0'` for the tenant (as `app_migrator`). NULL keeps sync off: people then come from sign-in only.
4. Syncs run every `DIRECTORY_SYNC_INTERVAL_MINUTES` (default 60; 0 = only "Sync now" in the Studio). A department or manager set by hand in the Studio survives syncs. People removed from the directory are deactivated, never deleted.
5. The department head rule follows `org_unit.head_user_id` up the tree; a department without a head falls through to its parent.

### Notifications

- Email: `SMTP_URL`, `SMTP_FROM`. Locally, Mailpit catches everything (`docs/local-testing.md`).
- Teams: `TEAMS_WEBHOOK_URL` points at the notification bot (POST `{recipient, title, text}`). Unset = Teams messages are marked `skipped`, visibly, in the delivery log.
- Templates are edited in the Studio per tenant (English and Arabic, conditions, preview). Dead messages show on the Studio dashboard with their error; resend by setting the row back to `queued` as the worker role.

### Tenant settings

- Portal name, logo (PNG, JPEG or WebP, 256 KB at most, checked by content), brand colour (one of the design system's validated accents), working week and holidays are edited by tenant-wide Studio admins under Studio, Settings.
- **Custom domain:** the admin enters the host name; the portal shows a TXT record `_portal-verify.<host>` with a token. After they add it and press Verify, operations must (a) point the host at the portal's load balancer (CNAME), (b) issue a TLS certificate for it (ACME on the load balancer), and (c) add it to the CSP `connect-src` only if the API is on another origin (it is not by default). Only a verified domain resolves to the tenant (`GET /api/v1/public/tenant-for-host`).
- The working week and holidays feed the SLA calendar: changing them changes due dates of timers started afterwards, not running ones.

### Delegation during leave

Leave services carry `typeSettings.absence` (which form fields hold the first day, last day and stand-in). When the request is approved, a delegation is created for those days, to the stand-in or else the requester's manager. Overlapping delegations are skipped, not overwritten; the person sees it under Delegation and can end it early.

## Operations (Phase 5 freeze)

- **Monitoring and alerts:** [ops/monitoring.md](ops/monitoring.md) (`scripts/ops/health-check.mjs`).
- **Backup and restore:** [ops/backup-restore.md](ops/backup-restore.md) (`scripts/ops/backup-restore-drill.sh`, quarterly).
- **Load test:** [perf/load-test.md](perf/load-test.md). **Volume:** seed a scratch database with `scripts/perf/seed.sql`, then `scripts/perf/seed-phase5.sql`, then `TEST_DB_NAME=<db> npm run perf:explain`.
- **Role passwords are cluster-wide.** `db:bootstrap` sets the passwords of the five roles for the whole PostgreSQL cluster. Bootstrapping a second database on the same cluster with other passwords (the test suite does this with `test-*` passwords) breaks every running process that uses the old ones (error `28P01`). In shared environments, use one cluster per environment, and always bootstrap with the passwords from that environment's secret store.
- **Autovacuum:** tuned per table in migration 0507 for `task`, `task_sla`, `task_search`, `outbox_event`, `idempotency_key`, `notification_message`.
