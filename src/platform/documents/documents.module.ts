import { Logger, Module } from '@nestjs/common';
import { ApprovalCoreModule } from '../approval/public-api';
import { CatalogCoreModule } from '../catalog/public-api';
import { DocumentsConsumer } from './documents.consumer';
import { DocumentsController, StudioDocumentsController } from './documents.controller';
import { DocumentsService, PDF_CONVERTER } from './documents.service';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { libreOfficePdf } from './pdf';

/** Documents in the API: Word templates in the Studio, a request's documents. */
@Module({
  imports: [ApprovalCoreModule, CatalogCoreModule],
  controllers: [StudioDocumentsController, DocumentsController],
  providers: [DocumentsService],
  exports: [DocumentsService],
})
export class DocumentsModule {}

const logger = new Logger('DocumentsPdf');

/** Documents in the worker: made when a request is approved, as Word and (with LibreOffice) PDF. */
@Module({
  imports: [ApprovalCoreModule, CatalogCoreModule],
  providers: [
    DocumentsService,
    DocumentsConsumer,
    {
      provide: PDF_CONVERTER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => libreOfficePdf(config.DOCUMENTS_PDF_CONVERTER, (m) => logger.warn(`PDF not made: ${m}`), { warmUp: true }),
    },
  ],
  exports: [DocumentsService],
})
export class DocumentsWorkerModule {}
