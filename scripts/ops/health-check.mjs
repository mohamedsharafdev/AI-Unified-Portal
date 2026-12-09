#!/usr/bin/env node
// Platform health check for monitoring. Reads app.ops_health() as the read-only role,
// compares every signal with its threshold and exits 0 (ok), 1 (warning) or 2 (critical).
//   MONITOR_DATABASE_URL=postgres://app_ro:...@host/portal node scripts/ops/health-check.mjs [--json] [--prom]
// --json prints one JSON object (for log-based alerting); --prom prints Prometheus text
// format (for the node_exporter textfile collector). Default output is one line per signal.
// Thresholds and what to do for each alert: docs/ops/monitoring.md.
import pg from 'pg';

const url = process.env.MONITOR_DATABASE_URL;
if (!url) {
  console.error('Set MONITOR_DATABASE_URL (the app_ro role)');
  process.exit(2);
}

// [warning, critical]; a value at or above a threshold raises that level.
const thresholds = {
  outbox_oldest_unpublished_seconds: [60, 300],
  outbox_retrying: [1, 50],
  audit_default_rows: [1, 1],
  notifications_dead_24h: [1, 20],
  notifications_queued_oldest_seconds: [300, 1800],
  directory_sync_failed_24h: [1, 3],
  directory_sync_running_over_1h: [1, 1],
  attachments_scanning_over_15m: [1, 10],
};
// Lower is worse: alert when the value drops to or below the threshold.
const floors = { audit_partition_months_ahead: [1, 0] };

const level = (signal, value) => {
  if (floors[signal]) {
    const [warn, crit] = floors[signal];
    return value <= crit ? 'critical' : value <= warn ? 'warning' : 'ok';
  }
  const t = thresholds[signal];
  if (!t) return 'info';
  return value >= t[1] ? 'critical' : value >= t[0] ? 'warning' : 'ok';
};

const client = new pg.Client({ connectionString: url, application_name: 'portal-health-check' });
let rows;
try {
  await client.connect();
  ({ rows } = await client.query('SELECT signal, value::float8 AS value FROM app.ops_health()'));
} catch (err) {
  console.error(`critical database_unreachable ${err.message}`);
  process.exit(2);
} finally {
  await client.end().catch(() => {});
}

const results = rows.map((r) => ({ signal: r.signal, value: r.value, level: level(r.signal, r.value) }));
const worst = results.some((r) => r.level === 'critical') ? 2 : results.some((r) => r.level === 'warning') ? 1 : 0;

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ at: new Date().toISOString(), status: ['ok', 'warning', 'critical'][worst], signals: results }));
} else if (process.argv.includes('--prom')) {
  for (const r of results) {
    console.log(`# TYPE portal_${r.signal} gauge`);
    console.log(`portal_${r.signal} ${r.value}`);
  }
  console.log('# TYPE portal_health_status gauge');
  console.log(`portal_health_status ${worst}`);
} else {
  for (const r of results) console.log(`${r.level.padEnd(8)} ${r.signal} ${r.value}`);
}
process.exit(worst);
