import { Module } from '@nestjs/common';
import { AiModule } from '../ai/public-api';
import { CatalogModule } from '../catalog/public-api';
import { AskService } from './ask.service';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({ imports: [CatalogModule, AiModule], controllers: [SearchController], providers: [SearchService, AskService], exports: [SearchService] })
export class SearchModule {}
