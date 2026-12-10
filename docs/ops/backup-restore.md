# Backup and restore

## What to run in production

| Layer | What | Target |
| --- | --- | --- |
| Continuous | WAL archiving with point-in-time recovery (managed PostgreSQL backups, or pgBackRest / WAL-G on Patroni) | RPO 5 minutes or less |
| Daily | Full base backup, kept 35 days; one monthly backup kept 12 months | RTO under 1 hour for the database |
| Logical | `pg_dump --format=custom` nightly, kept 14 days, stored in a different account or region | Restoring one tenant's data by hand; protection against a bad base backup |
| Object storage | Bucket versioning on, 30-day retention of old versions | Attachments deleted or overwritten by mistake |
| Secrets | Role passwords, IdP and directory secrets in the secret store, never in a backup | |

Role passwords and role settings live in the cluster, not in the database: a restore to a new cluster needs `npm run db:bootstrap` first (it creates the five roles and their timeouts), then the restore.

## The drill

`scripts/ops/backup-restore-drill.sh` proves a logical backup can be restored and used. It dumps a database, restores it into a new database on the same cluster, then checks:

1. the same migrations are applied;
2. every table in `app` has the same row count;
3. row-level security still holds: with no tenant in context, `app_rw`, `app_worker` and `app_ro` see no tasks; the worker sees exactly one tenant's tasks; the API role sees none without a user;
4. RLS flags, table owners, grants and policies are identical.

```
ADMIN_DATABASE_URL=postgres://postgres:...@host:5432/postgres SOURCE_DB=portal \
  scripts/ops/backup-restore-drill.sh            # add --keep to keep the restored copy
```

The restored database is dropped at the end (also when a check fails). The dump file is kept and its path printed.

Run it every quarter, and after any migration that changes ownership, grants or policies. Write the result in the change log.

### Result, 9 December 2026

| Database | Size | Rows | Dump | Restore and analyse | Result |
| --- | ---: | ---: | ---: | ---: | --- |
| Demo stack (`portal_p5j`) | 1.6 MB dump | 18,356 in 56 tables | 0.2 s | 0.6 s | Passed |
| Volume (`portal_perf`, 1.2M tasks) | 3.3 GB on disk, 241 MB dump | 6,084,234 in 58 tables | 21 s | 22 s | Passed |

The first run on the volume database failed, which is what a drill is for: `pg_restore` refused 24 service versions and 120,000 requests pointing at form versions that did not exist. The perf seed script had turned off foreign keys for speed (`session_replication_role = replica`) and never created the forms. The seed is fixed, and `scripts/ops/check-foreign-keys.sql` now lists any such rows in seconds, so a database loaded with foreign keys off can be checked before it is backed up. Production code never turns foreign keys off.

## Restoring for real

1. Stop the workers (they would start processing a half-restored outbox), then the API.
2. Point-in-time recovery from the provider or pgBackRest to the chosen time, into a new instance. For a logical dump: create the database with `npm run db:bootstrap` (`APP_DB_NAME=<new>`), then `pg_restore --exit-on-error --jobs=4 --dbname=<new> <file>` as a superuser, then `psql -f db/bootstrap/database.sql <new>` for the database-level grants.
3. Run `npm run db:migrate` (no-op if the dump is current).
4. Run `scripts/ops/health-check.mjs` against the new database. Expect `outbox_unpublished` above zero if events were in flight; the relay publishes them when workers start, and consumers are idempotent, so nothing runs twice.
5. Switch `DATABASE_URL` for API and workers, start the API, then the workers.
6. Notifications queued before the failure are sent once (each message row is unique per event, template and recipient). Tell the service desk the window during which requests may need to be re-entered (between the recovery point and the failure).
