import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from '../config/config';

@Injectable()
export class RedisService implements OnApplicationShutdown {
  private conn?: Redis;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Shared connection; BullMQ requires maxRetriesPerRequest = null. */
  connection(): Redis {
    if (!this.conn) {
      this.conn = new Redis(this.config.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: true });
    }
    return this.conn;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.conn) {
      await this.conn.quit().catch(() => undefined);
      this.conn = undefined;
    }
  }
}
