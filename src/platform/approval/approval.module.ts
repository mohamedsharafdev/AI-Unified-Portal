import { Module } from '@nestjs/common';
import { ApprovalConsumer } from './approval.consumer';
import { ApprovalController } from './approval.controller';
import { ApprovalService } from './approval.service';

@Module({ controllers: [ApprovalController], providers: [ApprovalService, ApprovalConsumer], exports: [ApprovalService] })
export class ApprovalModule {}

@Module({ providers: [ApprovalService, ApprovalConsumer], exports: [ApprovalService] })
export class ApprovalWorkerModule {}
