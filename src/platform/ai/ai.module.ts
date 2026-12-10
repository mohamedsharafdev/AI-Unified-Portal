import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

/** The AI layer: Claude or Azure OpenAI, chosen per tenant in the Studio. */
@Module({ controllers: [AiController], providers: [AiService], exports: [AiService] })
export class AiModule {}
