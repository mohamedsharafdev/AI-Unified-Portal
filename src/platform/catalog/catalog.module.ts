import { Module } from '@nestjs/common';
import { ApprovalCoreModule } from '../approval/public-api';
import { CatalogAdminController, CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

@Module({ imports: [ApprovalCoreModule], controllers: [CatalogController, CatalogAdminController], providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
