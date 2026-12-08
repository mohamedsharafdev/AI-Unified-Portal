# Unified Portal

One platform for ITSM, CRM, CTS and Case Workflow on a single Base Task model, shared engines and one Development Studio. Multi-tenant SaaS.

**Status:** Phase 0 (foundation) complete. Phase 1 (shared engines) in progress.

## Layout

```
db/bootstrap/        roles and database bootstrap (DBA, once per environment)
db/migrations/       versioned SQL migrations (up + down)
db/test-migrations/  test-only task classes (never deployed)
src/platform/shared/ config, database + RLS context, SSO auth, idempotency, outbox relay, consumers, maintenance
src/platform/<engine>/  shared engines (Phase 1)
src/modules/<module>/   business modules (Phase 4 onwards)
test/db/             database gate tests (section 10)
test/e2e/            HTTP and event pipeline tests
docs/                decisions, ERD, index plan, hardening checklist, runbook
```

## Local development

Requirements: Node 22, PostgreSQL 16, Redis 7.

```
npm ci
TEST_ADMIN_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test
```

The test setup builds a fresh database exactly like a real environment: bootstrap roles, run migrations as `app_migrator`, then add the test-only classes.

## Checks run in CI

`npm run lint`, `npm run typecheck`, `npm run boundaries`, `node scripts/check-table-ownership.mjs`, `node scripts/check-licences.mjs`, `npm audit`, gitleaks, migration reversibility, and the full test suite on PostgreSQL 16 and Redis 7.

See `docs/decisions.md` for design decisions and where they differ from the brief.
