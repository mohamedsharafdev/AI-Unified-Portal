import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { InsightsService } from './insights.service';

/** Admin dashboard, module reports and activity log (/api/v1/studio/insights/...). */
@Controller('studio/insights')
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Get('dashboard')
  dashboard() {
    return this.insights.dashboard();
  }

  @Get('reports/:app')
  report(@Param('app') app: string, @Query('days') days?: string) {
    return this.insights.report(app, days ? Number(days) : 30);
  }

  @Get('reports/:app/requests')
  requests(@Param('app') app: string, @Query('days') days?: string) {
    return this.insights.requests(app, days ? Number(days) : 30);
  }

  @Get('reports/:app/overview')
  overview(@Param('app') app: string, @Query('days') days?: string) {
    return this.insights.overview(app, days ? Number(days) : 30);
  }

  @Get('activity/:userId')
  activity(@Param('userId', ParseUUIDPipe) userId: string, @Query('before') before?: string) {
    return this.insights.activity(userId, before);
  }
}
