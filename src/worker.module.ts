import { Module } from '@nestjs/common';
import { CaseWorkflowWorkerModule } from './modules/case-workflow/public-api';
import { CtsWorkerModule } from './modules/cts/public-api';
import { ApprovalWorkerModule } from './platform/approval/public-api';
import { AttachmentWorkerModule } from './platform/attachment/public-api';
import { DocumentsWorkerModule } from './platform/documents/public-api';
import { NotificationWorkerModule } from './platform/notification/public-api';
import { PeopleWorkerModule } from './platform/people/public-api';
import { SlaWorkerModule } from './platform/sla/public-api';
import { BaseTaskWorkerModule } from './platform/task/public-api';
import { WorkerSharedModule } from './platform/shared/worker-shared.module';

/** Worker process: event consumers, SLA scanner, notification delivery, housekeeping. */
@Module({
  imports: [WorkerSharedModule, BaseTaskWorkerModule, ApprovalWorkerModule, SlaWorkerModule, NotificationWorkerModule, AttachmentWorkerModule, PeopleWorkerModule, DocumentsWorkerModule, CaseWorkflowWorkerModule, CtsWorkerModule],
})
export class WorkerModule {}
