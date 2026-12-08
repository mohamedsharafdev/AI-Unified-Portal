import { Global, Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { EventsModule } from './events/events.module';
import { MaintenanceService } from './maintenance/maintenance.service';

/** Platform services for the worker process (no HTTP, no auth). */
@Global()
@Module({
  imports: [ConfigModule, DatabaseModule, EventsModule],
  providers: [MaintenanceService],
  exports: [ConfigModule, DatabaseModule, EventsModule, MaintenanceService],
})
export class WorkerSharedModule {}
