import { Global, Module } from '@nestjs/common';
import { ApprovalCoreModule } from '../approval/public-api';
import { CatalogAdminController, CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { TypeSettingsRegistry } from './type-settings';

/** The catalog service and the type settings registry, without HTTP. Global: one registry that type modules register into. */
@Global()
@Module({ imports: [ApprovalCoreModule], providers: [CatalogService, TypeSettingsRegistry], exports: [CatalogService, TypeSettingsRegistry] })
export class CatalogCoreModule {}

@Module({ imports: [CatalogCoreModule], controllers: [CatalogController, CatalogAdminController], exports: [CatalogCoreModule] })
export class CatalogModule {}
