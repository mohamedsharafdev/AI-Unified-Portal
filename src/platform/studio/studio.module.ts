import { Module } from '@nestjs/common';
import { CatalogCoreModule } from '../catalog/public-api';
import { StudioController } from './studio.controller';
import { StudioService } from './studio.service';

/** Development Studio (API process only). */
@Module({ imports: [CatalogCoreModule], controllers: [StudioController], providers: [StudioService], exports: [StudioService] })
export class StudioModule {}
