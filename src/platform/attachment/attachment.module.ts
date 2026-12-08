import { Module } from '@nestjs/common';
import { AttachmentConsumer } from './attachment.consumer';
import { AttachmentController } from './attachment.controller';
import { AttachmentService } from './attachment.service';
import { OBJECT_STORAGE, S3ObjectStorage } from './object-storage';
import { ClamdScanner, VIRUS_SCANNER } from './virus-scanner';

const infra = [
  { provide: OBJECT_STORAGE, useClass: S3ObjectStorage },
  { provide: VIRUS_SCANNER, useClass: ClamdScanner },
];

@Module({ controllers: [AttachmentController], providers: [AttachmentService, ...infra], exports: [AttachmentService] })
export class AttachmentModule {}

@Module({ providers: [AttachmentService, AttachmentConsumer, ...infra], exports: [AttachmentService] })
export class AttachmentWorkerModule {}
