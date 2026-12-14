import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationReadService } from '../../src/platform/notification/notification-read.service';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { asUser, closeDatabase } from '../support/engine';

describe('notification read state', () => {
  let t: TenantFixture;
  let other: TenantFixture;
  const reads = new NotificationReadService();

  beforeAll(async () => {
    t = await createTenant('bellread');
    other = await createTenant('bellread2');
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('starts empty, remembers notes opened one by one, and is per person', async () => {
    expect(await asUser(t, t.alice, () => reads.state())).toEqual({ seenAt: null, read: [] });
    const s = await asUser(t, t.alice, () => reads.markRead({ keys: ['a:1', 'a:1', 'd:2'] }));
    expect(s.read.sort()).toEqual(['a:1', 'd:2']);
    // Again is fine; another person sees none of it.
    await asUser(t, t.alice, () => reads.markRead({ keys: ['a:1'] }));
    expect((await asUser(t, t.bob, () => reads.state())).read).toEqual([]);
    expect((await asUser(other, other.alice, () => reads.state())).read).toEqual([]);
  });

  it('mark all sets the watermark and clears single reads', async () => {
    const s = await asUser(t, t.alice, () => reads.markAll());
    expect(s.read).toEqual([]);
    expect(Date.parse(s.seenAt!)).toBeGreaterThan(Date.now() - 60_000);
    const again = await asUser(t, t.alice, () => reads.markRead({ keys: ['t:3'] }));
    expect(again).toMatchObject({ seenAt: s.seenAt, read: ['t:3'] });
  });

  it('refuses bad input, and RLS keeps rows to their owner', async () => {
    await expect(asUser(t, t.alice, () => reads.markRead({ keys: [] }))).rejects.toMatchObject({ response: { code: 'notification_keys_invalid' } });
    await expect(asUser(t, t.alice, () => reads.markRead({ keys: ['x'.repeat(201)] }))).rejects.toMatchObject({ response: { code: 'notification_keys_invalid' } });
    await expect(asUser(t, t.alice, () => reads.markRead({ other: 1 }))).rejects.toMatchObject({ response: { code: 'notification_keys_invalid' } });
    const rows = await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.notification_read WHERE tenant_id = $1`, [t.tenantId]);
    expect(rows.rows[0].n).toBe(1);
  });
});
