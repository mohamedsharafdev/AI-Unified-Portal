import { Global, Module } from '@nestjs/common';
import { ApprovalCoreModule } from '../approval/public-api';
import { CatalogModule } from '../catalog/public-api';
import { BaseTaskService } from './base-task.service';
import { Customer360Aggregator } from './customer-360';
import { TaskController } from './task.controller';
import { TaskTypeRegistry } from './task-type-registry';

/** Registries are global so type modules (ITSM, CRM...) can register handlers and providers. */
@Global()
@Module({
  imports: [ApprovalCoreModule, CatalogModule],
  controllers: [TaskController],
  providers: [TaskTypeRegistry, Customer360Aggregator, BaseTaskService],
  exports: [TaskTypeRegistry, Customer360Aggregator, BaseTaskService],
})
export class BaseTaskModule {}

/** Workers need the registries (type modules register into them) but no HTTP. */
@Global()
@Module({ providers: [TaskTypeRegistry, Customer360Aggregator], exports: [TaskTypeRegistry, Customer360Aggregator] })
export class BaseTaskWorkerModule {}
