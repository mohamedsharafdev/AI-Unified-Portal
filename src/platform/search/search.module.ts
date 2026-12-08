import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/public-api';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({ imports: [CatalogModule], controllers: [SearchController], providers: [SearchService], exports: [SearchService] })
export class SearchModule {}
