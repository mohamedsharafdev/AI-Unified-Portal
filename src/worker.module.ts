import { Module } from '@nestjs/common';
import { WorkerSharedModule } from './platform/shared/worker-shared.module';

@Module({ imports: [WorkerSharedModule] })
export class WorkerModule {}
