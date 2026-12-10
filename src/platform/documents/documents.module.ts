import { Module } from '@nestjs/common';
import { ApprovalCoreModule } from '../approval/public-api';
import { CatalogCoreModule } from '../catalog/public-api';
import { DocumentsConsumer } from './documents.consumer';
import { DocumentsController, SignatureController, StudioDocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

/** Documents in the API: signatures, stamps, Word templates in the Studio, a request's documents. */
@Module({
  imports: [ApprovalCoreModule, CatalogCoreModule],
  controllers: [SignatureController, StudioDocumentsController, DocumentsController],
  providers: [DocumentsService],
  exports: [DocumentsService],
})
export class DocumentsModule {}

/** Documents in the worker: made when a request is approved. */
@Module({ imports: [ApprovalCoreModule, CatalogCoreModule], providers: [DocumentsService, DocumentsConsumer], exports: [DocumentsService] })
export class DocumentsWorkerModule {}
