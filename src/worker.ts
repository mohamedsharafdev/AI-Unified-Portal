import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NotificationDeliveryService } from './platform/notification/public-api';
import { DirectorySyncService } from './platform/people/public-api';
import { EventConsumerHost } from './platform/shared/events/event-consumer-host.service';
import { OutboxRelayService } from './platform/shared/events/outbox-relay.service';
import { MaintenanceService } from './platform/shared/maintenance/maintenance.service';
import { SlaScannerService } from './platform/sla/public-api';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  await app.get(MaintenanceService).start();
  app.get(OutboxRelayService).start();
  app.get(EventConsumerHost).start();
  app.get(SlaScannerService).start();
  app.get(NotificationDeliveryService).start();
  app.get(DirectorySyncService).start();
}

void bootstrap();
