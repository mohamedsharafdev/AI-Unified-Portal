import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { RequestTransactionInterceptor } from './database/request-transaction.interceptor';
import { PgExceptionFilter } from './errors/pg-exception.filter';
import { EventsModule } from './events/events.module';
import { HealthController } from './health/health.controller';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor';

/**
 * Cross-cutting platform services for the HTTP API. Interceptor order matters:
 * the request transaction wraps idempotency, which wraps the handler.
 */
@Global()
@Module({
  imports: [ConfigModule, DatabaseModule, EventsModule, AuthModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: RequestTransactionInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: PgExceptionFilter },
  ],
  exports: [ConfigModule, DatabaseModule, EventsModule, AuthModule],
})
export class SharedPlatformModule {}
