# Unified Portal

One platform for ITSM, CRM, CTS and Case Workflow on a single Base Task model, shared engines and one Development Studio. Multi-tenant SaaS.

**Status:** Phase 0 (foundation) and Phase 1 (shared engines) built; Phase 1 awaiting review.

## Layout

```
db/bootstrap/        roles and database bootstrap (DBA, once per environment)
db/migrations/       versioned SQL migrations (up + down)
db/test-migrations/  test-only task classes (never deployed)
src/platform/shared/ config, database + RLS context, SSO auth, idempotency, outbox relay, consumers, maintenance
src/platform/<engine>/  shared engines: approval, delegation, sla, notification, attachment, renderer, catalog, task (BaseTask), search
src/modules/<module>/   business modules (Phase 4 onwards)
test/db/             database gate tests (section 10)
test/e2e/            HTTP and event pipeline tests
test/engines/        engine contract tests on the test-only task class
test/gate/           Phase gate tests (Phase 1: engines are type-agnostic, end to end over HTTP)
test/perf/           EXPLAIN baselines on a seeded 1M-task database (not part of npm test)
docs/                decisions, ERD, index plan, hardening checklist, runbook
```

## Local development

Requirements: Node 22, PostgreSQL 16, Redis 7, and an S3 API for the attachment tests (MinIO, or `TEST_S3_ENDPOINT` pointing elsewhere). ClamAV is simulated in tests by a small INSTREAM server.

```
npm ci
TEST_ADMIN_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test
```

The test setup builds a fresh database exactly like a real environment: bootstrap roles, run migrations as `app_migrator`, then add the test-only classes.

## Checks run in CI

`npm run lint`, `npm run typecheck`, `npm run boundaries`, `node scripts/check-table-ownership.mjs`, `node scripts/check-licences.mjs`, `npm audit`, gitleaks, migration reversibility, and the full test suite on PostgreSQL 16 and Redis 7.

See `docs/decisions.md` for design decisions and where they differ from the brief.
