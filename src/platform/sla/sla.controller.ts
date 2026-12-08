import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { SlaService } from './sla.service';

@Controller('tasks')
export class SlaController {
  constructor(private readonly sla: SlaService) {}

  @Get(':id/sla')
  timers(@Param('id', ParseUUIDPipe) id: string) {
    return this.sla.timersFor(id);
  }
}
