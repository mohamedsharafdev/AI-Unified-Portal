import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { AttachmentModule } from '../../platform/attachment/public-api';
import { DecisionGuardRegistry } from '../../platform/approval/public-api';
import { DelegationService } from '../../platform/delegation/public-api';
import { ReportRegistry } from '../../platform/insights/public-api';
import { CatalogCoreModule, TypeSettingsRegistry } from '../../platform/catalog/public-api';
import { RendererModule } from '../../platform/renderer/public-api';
import { SlaModule } from '../../platform/sla/public-api';
import { TaskTypeRegistry } from '../../platform/task/public-api';
import { CaseWorkflowController } from './case-workflow.controller';
import { CaseWorkflowService } from './case-workflow.service';
import { caseWorkflowReport } from './case-workflow.report';
import { caseSettingsValidator } from './case-workflow.settings';
import { CaseFulfilmentHandler, WorkflowCaseHandler } from './workflow-case.handler';
import { WorkflowCaseLifecycle } from './workflow-case.lifecycle';

@Injectable()
class CaseWorkflowRegistrar implements OnModuleInit {
  constructor(
    private readonly types: TaskTypeRegistry,
    private readonly handler: WorkflowCaseHandler,
    private readonly fulfilment: CaseFulfilmentHandler,
  ) {}
  onModuleInit(): void {
    this.types.register(this.handler);
    this.types.register(this.fulfilment);
  }
}

/** API-only registrations: service settings validation, the approval decision guard and the module report. */
@Injectable()
class CaseWorkflowApiRegistrar implements OnModuleInit {
  constructor(
    private readonly settings: TypeSettingsRegistry,
    private readonly guards: DecisionGuardRegistry,
    private readonly cases: CaseWorkflowService,
    private readonly reports: ReportRegistry,
  ) {}
  onModuleInit(): void {
    this.settings.register(caseSettingsValidator);
    this.guards.register(this.cases);
    this.reports.register(caseWorkflowReport);
  }
}

/** Case Workflow in the API process: the task types, the request actions, the settings validator and the decision guard. */
@Module({
  imports: [AttachmentModule, SlaModule],
  controllers: [CaseWorkflowController],
  providers: [WorkflowCaseHandler, CaseFulfilmentHandler, CaseWorkflowRegistrar, CaseWorkflowService, CaseWorkflowApiRegistrar],
})
export class CaseWorkflowModule {}

/** Case Workflow in the worker: the task types plus the event-driven lifecycle. */
@Module({
  imports: [RendererModule, CatalogCoreModule],
  providers: [{ provide: WorkflowCaseHandler, useValue: new WorkflowCaseHandler() }, CaseFulfilmentHandler, CaseWorkflowRegistrar, DelegationService, WorkflowCaseLifecycle],
})
export class CaseWorkflowWorkerModule {}
