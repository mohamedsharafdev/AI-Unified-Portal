import { Controller, Get, HttpCode, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/public.decorator';
import { DatabaseService } from '../database/database.service';
import { RedisService } from '../events/redis.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get()
  @HttpCode(200)
  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.db.query('rw', 'SELECT 1');
      await this.redis.connection().ping();
    } catch {
      throw new ServiceUnavailableException('Dependency unavailable');
    }
    return { status: 'ok' };
  }
}
