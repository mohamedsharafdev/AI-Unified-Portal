import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { AttachmentConsumer } from './attachment.consumer';
import { AttachmentController } from './attachment.controller';
import { AttachmentService } from './attachment.service';
import { DevStorageController, LocalObjectStorage, LocalScanner } from './local-storage';
import { OBJECT_STORAGE, S3ObjectStorage } from './object-storage';
import { ClamdScanner, VIRUS_SCANNER } from './virus-scanner';

// S3 + ClamAV in every real deployment; local stand-ins only for the local Docker stack.
const infra = [
  LocalObjectStorage,
  {
    provide: OBJECT_STORAGE,
    inject: [APP_CONFIG, LocalObjectStorage],
    useFactory: (c: AppConfig, local: LocalObjectStorage) => (c.STORAGE_DRIVER === 'local' ? local : new S3ObjectStorage(c)),
  },
  {
    provide: VIRUS_SCANNER,
    inject: [APP_CONFIG],
    useFactory: (c: AppConfig) => (c.STORAGE_DRIVER === 'local' ? new LocalScanner() : new ClamdScanner(c)),
  },
];

@Module({ controllers: [AttachmentController, DevStorageController], providers: [AttachmentService, ...infra], exports: [AttachmentService] })
export class AttachmentModule {}

@Module({ providers: [AttachmentService, AttachmentConsumer, ...infra], exports: [AttachmentService] })
export class AttachmentWorkerModule {}
