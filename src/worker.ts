import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { EventConsumerHost } from './platform/shared/events/event-consumer-host.service';
import { OutboxRelayService } from './platform/shared/events/outbox-relay.service';
import { MaintenanceService } from './platform/shared/maintenance/maintenance.service';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  await app.get(MaintenanceService).start();
  app.get(OutboxRelayService).start();
  app.get(EventConsumerHost).start();
}

void bootstrap();
