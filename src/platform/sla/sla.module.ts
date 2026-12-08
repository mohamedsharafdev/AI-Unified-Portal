import { Module } from '@nestjs/common';
import { SlaScannerService } from './sla-scanner.service';
import { SlaConsumer } from './sla.consumer';
import { SlaController } from './sla.controller';
import { SlaService } from './sla.service';

@Module({ controllers: [SlaController], providers: [SlaService], exports: [SlaService] })
export class SlaModule {}

@Module({ providers: [SlaService, SlaConsumer, SlaScannerService], exports: [SlaService, SlaScannerService] })
export class SlaWorkerModule {}
