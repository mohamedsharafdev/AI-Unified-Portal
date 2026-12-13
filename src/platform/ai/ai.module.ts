import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { CatalogCoreModule } from '../catalog/public-api';
import { ScanController } from './scan.controller';
import { ScanService } from './scan.service';

/** The AI layer: Claude or Azure OpenAI, chosen per tenant in the Studio. */
@Module({ imports: [CatalogCoreModule], controllers: [AiController, ScanController], providers: [AiService, ScanService], exports: [AiService, ScanService] })
export class AiModule {}
