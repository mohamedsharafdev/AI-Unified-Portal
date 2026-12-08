import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { localeOf } from '../../platform/shared/http/locale';
import { parseBody } from '../../platform/shared/http/validation';
import { CaseWorkflowService, decisionBody, fulfilmentBody, resubmitBody } from './case-workflow.service';

@Controller('case-workflow')
export class CaseWorkflowController {
  constructor(private readonly cases: CaseWorkflowService) {}

  @Get('cases/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Headers('accept-language') lang?: string) {
    return this.cases.view(id, localeOf(lang));
  }

  @Post('cases/:id/decisions')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.cases.decide(id, parseBody(decisionBody, body));
  }

  @Post('cases/:id/resubmit')
  @HttpCode(200)
  resubmit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.cases.resubmit(id, parseBody(resubmitBody, body).formData);
  }

  @Post('fulfilment/:id/complete')
  @HttpCode(200)
  async complete(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.cases.completeFulfilment(id, parseBody(fulfilmentBody, body));
    return { completed: true };
  }
}
