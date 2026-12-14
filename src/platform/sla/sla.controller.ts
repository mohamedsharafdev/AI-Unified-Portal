import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { SlaService } from './sla.service';

@Controller('tasks')
export class SlaController {
  constructor(private readonly sla: SlaService) {}

  /** Running deadlines of several items at once (?ids=a,b,c), for lists. */
  @Get('deadlines')
  deadlines(@Query('ids') ids?: string) {
    return this.sla.liveDeadlines((ids ?? '').split(','));
  }

  @Get(':id/sla')
  timers(@Param('id', ParseUUIDPipe) id: string) {
    return this.sla.timersFor(id);
  }
}
