import { Body, Controller, Get, Put } from '@nestjs/common';
import { AiService } from './ai.service';

/** AI status for everyone (is it on?), and the Studio choice of provider. */
@Controller()
export class AiController {
  constructor(private readonly ai: AiService) {}

  @Get('ai/status')
  status() {
    return this.ai.status();
  }

  @Put('studio/settings/ai')
  set(@Body() body: unknown) {
    return this.ai.setProvider(body);
  }
}
