import { Inject, Injectable, Logger, type OnApplicationShutdown, Optional } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { DatabaseService } from '../shared/database/database.service';
import { CHANNEL_ADAPTERS, type ChannelAdapter, type OutgoingMessage, SmtpChannel } from './channels';

const MAX_ATTEMPTS = 5;

interface QueuedRow {
  id: string;
  tenant_id: string;
  channel: OutgoingMessage['channel'];
  address: string;
  subject: string | null;
  body: string;
  attempts: number;
}

/**
 * Sends queued messages. Claims with a lease (SKIP LOCKED), so several workers
 * can run; retries with exponential backoff, then marks the message dead.
 * A channel without an adapter marks its messages skipped, visibly.
 */
@Injectable()
export class NotificationDeliveryService implements OnApplicationShutdown {
  private readonly logger = new Logger(NotificationDeliveryService.name);
  private readonly adapters = new Map<string, ChannelAdapter>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    smtp: SmtpChannel,
    @Optional() @Inject(CHANNEL_ADAPTERS) extra: ChannelAdapter[] = [],
  ) {
    if (smtp.enabled) this.adapters.set('email', smtp);
    for (const a of extra) this.adapters.set(a.channel, a);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.deliverOnce()
        .catch((e: Error) => this.logger.error(`delivery pass failed: ${e.message}`))
        .finally(() => (this.running = undefined));
    }, this.config.NOTIFICATION_POLL_INTERVAL_MS);
  }

  async deliverOnce(batch = 50): Promise<{ sent: number; failed: number; skipped: number }> {
    const { rows } = await this.db.query<QueuedRow>('worker', `SELECT * FROM app.notification_claim($1, interval '5 minutes')`, [batch]);
    const result = { sent: 0, failed: 0, skipped: 0 };
    for (const m of rows) {
      const adapter = this.adapters.get(m.channel);
      if (!adapter) {
        await this.mark(m, 'skipped', `channel ${m.channel} is not configured`, null);
        result.skipped++;
        continue;
      }
      try {
        await adapter.send({ id: m.id, channel: m.channel, address: m.address, subject: m.subject, body: m.body });
        await this.mark(m, 'sent', null, null);
        result.sent++;
      } catch (e) {
        const dead = m.attempts >= MAX_ATTEMPTS;
        const retryAt = dead ? null : new Date(Date.now() + 30_000 * 2 ** (m.attempts - 1));
        await this.mark(m, dead ? 'dead' : 'failed', (e as Error).message, retryAt);
        result.failed++;
      }
    }
    return result;
  }

  private async mark(m: QueuedRow, status: string, error: string | null, retryAt: Date | null): Promise<void> {
    await this.db.query('worker', 'SELECT app.notification_mark($1, $2, $3, $4, $5)', [m.tenant_id, m.id, status, error, retryAt]);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}
