#!/usr/bin/env bash
# Starts the portal for local development and the browser gate test (never for
# production): test IdP, database with the demo tenant, API, worker and the web
# app. PostgreSQL 16 and Redis must already be running.
#
#   ADMIN_DATABASE_URL=postgres://postgres:...@localhost:5432/postgres \
#   REDIS_URL=redis://localhost:6379/3 scripts/dev/portal-stack.sh
#
# Optional: APP_DB_NAME (default portal_dev), WEB_MODE=dev|preview (default dev;
# CI uses preview, the production build), WEB_HOST (default localhost; Docker uses
# 0.0.0.0), FOLLOW=1 to stay in the foreground and print the logs (Docker).
# Logs and PIDs go to .tmp/stack/.
# Stop with: kill $(cat .tmp/stack/*.pid)
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
: "${ADMIN_DATABASE_URL:?set ADMIN_DATABASE_URL (admin connection to PostgreSQL)}"
: "${REDIS_URL:?set REDIS_URL}"
db="${APP_DB_NAME:-portal_dev}"
web_mode="${WEB_MODE:-dev}"
web_host="${WEB_HOST:-localhost}"
state="$root/.tmp/stack"
mkdir -p "$state" web/.tmp

# Local-only passwords: this stack is for a developer machine or a CI runner.
export APP_DB_NAME="$db" APP_MIGRATOR_PASSWORD=dev-migrator APP_RW_PASSWORD=dev-rw \
  APP_WORKER_PASSWORD=dev-worker APP_RO_PASSWORD=dev-ro APP_AUDIT_PASSWORD=dev-audit
db_host="$(node -e 'const u=new URL(process.argv[1]);process.stdout.write(u.host)' "$ADMIN_DATABASE_URL")"
migrator_url="postgres://app_migrator:dev-migrator@${db_host}/${db}"

# 1. Self-signed certificate for the test IdP (tenant_idp accepts https issuers only).
if [[ ! -f web/.tmp/idp-cert.pem ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=localhost" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -keyout web/.tmp/idp-key.pem -out web/.tmp/idp-cert.pem 2>/dev/null
fi

# 2. Database: roles, schema, demo tenant.
node scripts/db-bootstrap.mjs
DATABASE_URL="$migrator_url" npm run --silent db:migrate
npm run --silent build

export NODE_ENV=development PORT=3000 DATABASE_SSL_MODE=disable PRINCIPAL_CACHE_TTL_SECONDS=10 \
  STORAGE_DRIVER=local LOCAL_STORAGE_DIR="$state/objects" \
  DATABASE_URL_RW="postgres://app_rw:dev-rw@${db_host}/${db}" \
  DATABASE_URL_WORKER="postgres://app_worker:dev-worker@${db_host}/${db}" \
  NODE_EXTRA_CA_CERTS="$root/web/.tmp/idp-cert.pem" \
  DIRECTORY_CLIENT_ID=portal-directory DIRECTORY_CLIENT_SECRET=dev-directory-secret \
  TEAMS_WEBHOOK_URL=https://localhost:8443/teams/messages PORTAL_BASE_URL="http://localhost:5173" \
  SMTP_URL="${SMTP_URL:-smtp://localhost:1025}" SMTP_FROM="Services Portal <portal@demo.example>"
MIGRATOR_URL="$migrator_url" node scripts/dev/seed-demo.mjs

start() { # name, then the command
  local name="$1"; shift
  nohup "$@" >"$state/$name.log" 2>&1 &
  echo $! >"$state/$name.pid"
}
wait_for() { # url, name
  for _ in $(seq 1 60); do curl -ksf -o /dev/null "$1" && return 0; sleep 1; done
  echo "$2 did not start; see $state/$2.log" >&2
  exit 1
}

# 3. Processes.
start idp node web/e2e/support/test-idp.mjs --port 8443 --users web/e2e/support/users.json \
  --cert web/.tmp/idp-cert.pem --key web/.tmp/idp-key.pem --audience api://unified-portal
wait_for https://localhost:8443/.well-known/openid-configuration idp
start api node dist/main.js
start worker node dist/worker.js
wait_for http://localhost:3000/api/v1/public/login-config?tenant=demo api
if [[ "$web_mode" == preview ]]; then
  # NODE_ENV is development for the API above; the web build must be production.
  (cd web && NODE_ENV=production npm run --silent build)
  start web npm --prefix web run preview -- --host "$web_host" --port 5173 --strictPort
else
  start web npm --prefix web run dev -- --host "$web_host" --port 5173 --strictPort
fi
wait_for http://localhost:5173/ web

echo "Portal: http://localhost:5173/?tenant=demo (sign in as any user listed; logs in $state)"

if [[ "${FOLLOW:-0}" == 1 ]]; then
  trap 'kill $(cat "$state"/*.pid) 2>/dev/null; exit 0' TERM INT
  tail -n +1 -F "$state"/*.log &
  wait -n $(cat "$state"/{idp,api,worker,web}.pid) 2>/dev/null || true
  echo "A portal process stopped; see the logs above." >&2
  exit 1
fi
