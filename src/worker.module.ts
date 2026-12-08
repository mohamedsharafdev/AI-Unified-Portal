import { Module } from '@nestjs/common';
import { ApprovalWorkerModule } from './platform/approval/public-api';
import { AttachmentWorkerModule } from './platform/attachment/public-api';
import { NotificationWorkerModule } from './platform/notification/public-api';
import { SlaWorkerModule } from './platform/sla/public-api';
import { BaseTaskWorkerModule } from './platform/task/public-api';
import { WorkerSharedModule } from './platform/shared/worker-shared.module';

/** Worker process: event consumers, SLA scanner, notification delivery, housekeeping. */
@Module({
  imports: [WorkerSharedModule, BaseTaskWorkerModule, ApprovalWorkerModule, SlaWorkerModule, NotificationWorkerModule, AttachmentWorkerModule],
})
export class WorkerModule {}
