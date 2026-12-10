import { Global, Module } from '@nestjs/common';
import { ApprovalConsumer } from './approval.consumer';
import { ApprovalController } from './approval.controller';
import { ApprovalService, DecisionGuardRegistry } from './approval.service';

/** The service alone, for modules that call the approval engine (catalog, task). One instance per app. */
@Global()
@Module({ providers: [ApprovalService, DecisionGuardRegistry], exports: [ApprovalService, DecisionGuardRegistry] })
export class ApprovalCoreModule {}

/** HTTP side. Consumers run only in the worker process. */
@Module({ imports: [ApprovalCoreModule], controllers: [ApprovalController], exports: [ApprovalCoreModule] })
export class ApprovalModule {}

@Module({ imports: [ApprovalCoreModule], providers: [ApprovalConsumer], exports: [ApprovalCoreModule] })
export class ApprovalWorkerModule {}
