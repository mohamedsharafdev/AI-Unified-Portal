import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalCoreModule } from '../../platform/approval/public-api';
import { TaskTypeRegistry } from '../../platform/task/public-api';
import { WorkflowCaseHandler } from './workflow-case.handler';
import { WorkflowCaseLifecycle } from './workflow-case.lifecycle';

@Injectable()
class WorkflowCaseRegistrar implements OnModuleInit {
  constructor(
    private readonly types: TaskTypeRegistry,
    private readonly handler: WorkflowCaseHandler,
  ) {}
  onModuleInit(): void {
    this.types.register(this.handler);
  }
}

/** Case Workflow in the API process: the workflow_case task type. */
@Module({ providers: [WorkflowCaseHandler, WorkflowCaseRegistrar] })
export class CaseWorkflowModule {}

/** Case Workflow in the worker: the type plus the approval-driven lifecycle. */
@Module({ imports: [ApprovalCoreModule], providers: [WorkflowCaseHandler, WorkflowCaseRegistrar, WorkflowCaseLifecycle] })
export class CaseWorkflowWorkerModule {}
