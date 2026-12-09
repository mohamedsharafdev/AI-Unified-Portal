#!/usr/bin/env bash
# Backup and restore drill. Dumps a portal database, restores it into a new
# database on the same cluster, and proves the copy is usable:
#   1. same migrations applied,
#   2. same row count in every table of the app schema,
#   3. row-level security still holds for the API role (no tenant: no rows;
#      a tenant: exactly that tenant's rows),
#   4. ownership, grants and RLS flags survived (no table lost FORCE RLS).
#
# Usage:
#   ADMIN_DATABASE_URL=postgres://postgres:...@host:5432/postgres \
#   SOURCE_DB=portal TARGET_DB=portal_restore_drill \
#   scripts/ops/backup-restore-drill.sh [--keep]
#
# The target database must not exist. It is dropped at the end unless --keep.
# The dump file is written to $DUMP_DIR (default: a temp folder) and kept.
set -euo pipefail

: "${ADMIN_DATABASE_URL:?set ADMIN_DATABASE_URL to a superuser connection}"
: "${SOURCE_DB:?set SOURCE_DB}"
TARGET_DB="${TARGET_DB:-${SOURCE_DB}_drill}"
DUMP_DIR="${DUMP_DIR:-$(mktemp -d)}"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1

for n in "$SOURCE_DB" "$TARGET_DB"; do
  [[ "$n" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || { echo "Bad database name: $n" >&2; exit 2; }
done

base="${ADMIN_DATABASE_URL%/*}"
src="$base/$SOURCE_DB"
dst="$base/$TARGET_DB"
here="$(cd "$(dirname "$0")/../.." && pwd)"
dump="$DUMP_DIR/$SOURCE_DB-$(date -u +%Y%m%dT%H%M%SZ).dump"
q() { psql "$1" -v ON_ERROR_STOP=1 -XAtq -c "$2"; }
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

if [[ -n "$(q "$ADMIN_DATABASE_URL" "SELECT 1 FROM pg_database WHERE datname='$TARGET_DB'")" ]]; then
  fail "target database $TARGET_DB already exists"
fi

created=0
cleanup() {
  if [[ $created -eq 1 && $KEEP -eq 0 ]]; then
    psql "$ADMIN_DATABASE_URL" -XAtq -c "DROP DATABASE IF EXISTS \"$TARGET_DB\"" >/dev/null || true
  fi
}
trap cleanup EXIT

step "Backup $SOURCE_DB"
t0=$(date +%s.%N)
pg_dump --format=custom --compress=6 --file="$dump" "$src"
t1=$(date +%s.%N)
size=$(du -h "$dump" | cut -f1)
printf 'Dump %s (%s) in %.1f s\n' "$dump" "$size" "$(echo "$t1 - $t0" | bc)"

step "Restore into $TARGET_DB"
q "$ADMIN_DATABASE_URL" "CREATE DATABASE \"$TARGET_DB\" OWNER app_migrator ENCODING 'UTF8' TEMPLATE template0"
created=1
t2=$(date +%s.%N)
pg_restore --exit-on-error --jobs=4 --dbname="$dst" "$dump"
# Database-level grants are not part of a per-database dump.
psql "$dst" -v ON_ERROR_STOP=1 -Xq -f "$here/db/bootstrap/database.sql"
q "$dst" "ANALYZE"
t3=$(date +%s.%N)
printf 'Restore and analyse in %.1f s\n' "$(echo "$t3 - $t2" | bc)"

step "Check migrations"
m_src=$(q "$src" "SELECT string_agg(name, ',' ORDER BY id) FROM public.pgmigrations")
m_dst=$(q "$dst" "SELECT string_agg(name, ',' ORDER BY id) FROM public.pgmigrations")
[[ "$m_src" == "$m_dst" ]] || fail "migration lists differ"
echo "Same $(tr ',' '\n' <<<"$m_dst" | wc -l) migrations, latest $(tr ',' '\n' <<<"$m_dst" | tail -1)"

step "Check row counts"
count_sql="SELECT string_agg(format('%s=%s', c.relname,
             (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM app.%I', c.relname), false, true, '')))[1]::text),
             ' ' ORDER BY c.relname)
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'app' AND c.relkind IN ('r','p') AND NOT c.relispartition"
c_src=$(q "$src" "$count_sql")
c_dst=$(q "$dst" "$count_sql")
if [[ "$c_src" != "$c_dst" ]]; then
  diff <(tr ' ' '\n' <<<"$c_src") <(tr ' ' '\n' <<<"$c_dst") || true
  fail "row counts differ"
fi
tables=$(tr ' ' '\n' <<<"$c_dst" | wc -l)
rows=$(tr ' ' '\n' <<<"$c_dst" | cut -d= -f2 | paste -sd+ | bc)
echo "Same counts in $tables tables ($rows rows)"

step "Check row-level security"
tenant=$(q "$dst" "SELECT tenant_id FROM app.task GROUP BY 1 ORDER BY count(*) DESC LIMIT 1")
[[ -n "$tenant" ]] || fail "no tasks to check RLS with"
expected=$(q "$dst" "SELECT count(*) FROM app.task WHERE tenant_id = '$tenant'")
as_role() { # role, tenant ('' for none): count of tasks that role can see
  psql "$dst" -XAtq -v ON_ERROR_STOP=1 <<SQL
BEGIN; SET LOCAL ROLE $1;
SELECT set_config('app.tenant_id', '$2', true) \\g /dev/null
SELECT count(*) FROM app.task;
ROLLBACK;
SQL
}
for role in app_rw app_worker app_ro; do
  n=$(as_role "$role" "")
  [[ "$n" == "0" ]] || fail "$role sees $n tasks without a tenant"
done
scoped=$(as_role app_worker "$tenant")
[[ "$scoped" == "$expected" ]] || fail "app_worker sees $scoped tasks for the tenant, expected $expected"
anon=$(as_role app_rw "$tenant")
[[ "$anon" == "0" ]] || fail "app_rw with a tenant but no user sees $anon tasks"
echo "No tenant: 0 tasks for app_rw, app_worker, app_ro."
echo "Tenant $tenant: app_worker sees $scoped of $expected; app_rw without a user sees 0"

step "Check RLS flags, owners and grants"
flags_sql="SELECT string_agg(format('%s:%s%s:%s', c.relname, c.relrowsecurity::int, c.relforcerowsecurity::int, pg_get_userbyid(c.relowner)), ' ' ORDER BY c.relname)
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'app' AND c.relkind IN ('r','p')"
grants_sql="SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema = 'app'"
[[ "$(q "$src" "$flags_sql")" == "$(q "$dst" "$flags_sql")" ]] || fail "RLS flags or owners differ"
[[ "$(q "$src" "$grants_sql")" == "$(q "$dst" "$grants_sql")" ]] || fail "table grants differ"
policies=$(q "$dst" "SELECT count(*) FROM pg_policies WHERE schemaname = 'app'")
[[ "$(q "$src" "SELECT count(*) FROM pg_policies WHERE schemaname = 'app'")" == "$policies" ]] || fail "policies differ"
echo "RLS flags, owners, $(q "$dst" "$grants_sql") grants and $policies policies match"

[[ $KEEP -eq 0 ]] && echo && echo "Dropping $TARGET_DB (pass --keep to keep it)."
echo; echo "DRILL PASSED"
