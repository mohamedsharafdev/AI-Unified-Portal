import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalService } from '../../src/platform/approval/approval.service';
import { SmtpChannel, type ChannelAdapter } from '../../src/platform/notification/channels';
import { NotificationConsumer } from '../../src/platform/notification/notification.consumer';
import { NotificationDeliveryService } from '../../src/platform/notification/notification-delivery.service';
import { NotificationService } from '../../src/platform/notification/notification.service';
import { loadConfig } from '../../src/platform/shared/config/config';
import { closePools, createTenant, inTx, insertTask, pool, type TenantFixture, userCtx } from '../support/db';
import { addUsers, asUser, closeDatabase, database } from '../support/engine';
import { EventPump } from '../support/pump';
import { setTestEnv } from '../support/app';

describe('notification engine (contract: test_dummy class)', () => {
  let t: TenantFixture;
  let u: Record<string, string>;
  let pump: EventPump;
  setTestEnv();
  const config = { ...loadConfig(), SMTP_URL: 'json:' };
  const notifications = new NotificationService(config);
  const approvals = new ApprovalService();
  const admin = { roles: ['platform.notification_admin', 'platform.catalog_admin'] };

  const messages = (taskId: string) =>
    pool('app_migrator')
      .query(`SELECT recipient_id, channel, locale, subject, body, status, attempts FROM app.notification_message WHERE task_id = $1 ORDER BY created_at, id`, [taskId])
      .then((r) => r.rows);

  beforeAll(async () => {
    t = await createTenant('ntf');
    u = await addUsers(t, ['manager', 'admin2']);
    await pool('app_migrator').query(`UPDATE app.app_user SET manager_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.alice, u.manager]);
    await pool('app_migrator').query(`UPDATE app.app_user SET locale = 'ar' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, u.manager]);
    await asUser(t, t.bob, async () => {
      await notifications.createTemplate({
        code: 'approval-needed', eventType: 'approval.step_opened.v1', channel: 'email', recipients: ['approvers'],
        bodies: [
          { locale: 'en', subject: 'Approval needed: {{ task.number }}', body: '<p>{{ task.short_description }}</p><a href="{{ task.link }}">Open</a>' },
          { locale: 'ar', subject: 'مطلوب اعتماد: {{ task.number }}', body: '<p dir="rtl">{{ task.short_description }}</p>' },
        ],
      });
      await notifications.createTemplate({
        code: 'created-sms', eventType: 'task.created.v1', channel: 'sms', recipients: ['requester'],
        bodies: [{ locale: 'en', body: 'Request {{ task.number }} received' }],
      });
    }, admin);
    pump = new EventPump();
    new NotificationConsumer(pump.registry, notifications).onModuleInit();
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('rejects templates without an English fallback or for unknown events', async () => {
    await expect(
      asUser(t, t.bob, () => notifications.createTemplate({ code: 'no-english', eventType: 'task.created.v1', channel: 'email', recipients: ['requester'], bodies: [{ locale: 'ar', body: 'x' }] }), admin),
    ).rejects.toMatchObject({ response: { code: 'template_invalid' } });
    await expect(
      asUser(t, t.bob, () => notifications.createTemplate({ code: 'unknown-event', eventType: 'foo.bar.v1', channel: 'email', recipients: ['requester'], bodies: [{ locale: 'en', body: 'x' }] }), admin),
    ).rejects.toMatchObject({ response: { code: 'template_event_unknown' } });
  });

  it('queues one message per recipient in their language, escaped, and never twice', async () => {
    const def = await asUser(t, t.bob, () =>
      approvals.createDefinitionVersion('notify-flow', 'N', { stages: [{ key: 'm', name: 'M', approvers: [{ type: 'manager_of_requester' }] }] }), admin);
    await asUser(t, u.admin2!, () => approvals.publishDefinitionVersion(def.versionId), admin);
    const taskId = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) =>
      insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice, shortDescription: 'Laptop <b>urgent</b>' }),
    ).then((r) => r.id);
    await asUser(t, t.alice, () => approvals.start({ taskId, definitionVersionId: def.versionId, requesterId: t.alice, context: {} }));
    await pump.drain(t.tenantId);
    await pump.drain(t.tenantId); // redelivery attempt: dedupe
    const msgs = await messages(taskId);
    const email = msgs.filter((m) => m.channel === 'email');
    expect(email).toHaveLength(1);
    expect(email[0]).toMatchObject({ recipient_id: u.manager, locale: 'ar' });
    expect(email[0].subject).toMatch(/^مطلوب اعتماد: TST\d{7}$/);
    expect(email[0].body).toContain('Laptop &lt;b&gt;urgent&lt;/b&gt;');
    expect(msgs.filter((m) => m.channel === 'sms')).toHaveLength(1);
  });

  it('delivers email, skips unconfigured channels, retries failures and gives up after 5 attempts', async () => {
    const delivery = new NotificationDeliveryService(database(), config, new SmtpChannel(config), []);
    // Other tenants' queued messages are claimed too; this test only checks its own.
    const res = await delivery.deliverOnce(500);
    expect(res.sent).toBeGreaterThanOrEqual(1);
    expect(res.skipped).toBeGreaterThanOrEqual(1);
    const byStatus = await pool('app_migrator').query(
      `SELECT channel, status FROM app.notification_message WHERE tenant_id = $1 ORDER BY channel`, [t.tenantId]);
    expect(byStatus.rows).toEqual([{ channel: 'email', status: 'sent' }, { channel: 'sms', status: 'skipped' }]);

    const failing: ChannelAdapter = { channel: 'sms', send: async () => { throw new Error('gateway down'); } };
    const failingDelivery = new NotificationDeliveryService(database(), config, new SmtpChannel({ ...config, SMTP_URL: undefined }), [failing]);
    const taskId = await inTx(pool('app_rw'), userCtx(t, t.alice), (c) => insertTask(c, t.tenantId, { companyId: t.companyA, openedBy: t.alice })).then((r) => r.id);
    await pump.drain(t.tenantId);
    for (let i = 0; i < 5; i++) {
      await pool('app_migrator').query(`UPDATE app.notification_message SET available_at = now() WHERE task_id = $1`, [taskId]);
      await failingDelivery.deliverOnce(500);
    }
    const [m] = await messages(taskId);
    expect(m).toMatchObject({ status: 'dead', attempts: 5 });
  });
});
