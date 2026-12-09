import { afterAll, describe, expect, it } from 'vitest';
import { closePools, pgCode, pool } from '../support/db';

describe('ops health signals', () => {
  afterAll(closePools);

  it('gives the monitoring role counts only, across tenants', async () => {
    const { rows } = await pool('app_ro').query<{ signal: string; value: string }>('SELECT signal, value FROM app.ops_health()');
    const signals = Object.fromEntries(rows.map((r) => [r.signal, Number(r.value)]));
    expect(Object.keys(signals)).toEqual(
      expect.arrayContaining([
        'outbox_oldest_unpublished_seconds',
        'audit_default_rows',
        'audit_partition_months_ahead',
        'notifications_dead_24h',
        'directory_sync_failed_24h',
        'attachments_scanning_over_15m',
        'sla_overdue_requests',
      ]),
    );
    for (const v of Object.values(signals)) expect(Number.isFinite(v)).toBe(true);
    // The daily job keeps audit partitions three months ahead.
    expect(signals.audit_partition_months_ahead).toBeGreaterThanOrEqual(1);
  });

  it('is not callable by the API or worker roles', async () => {
    for (const role of ['app_rw', 'app_worker'] as const) {
      await expect(pool(role).query('SELECT * FROM app.ops_health()')).rejects.toSatisfy((e) => pgCode(e) === '42501');
    }
  });
});
