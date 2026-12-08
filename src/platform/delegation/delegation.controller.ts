import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../shared/http/validation';
import { DelegationService } from './delegation.service';

const createBody = z.object({
  delegateId: z.string().uuid(),
  validFrom: z.coerce.date(),
  validTo: z.coerce.date(),
  reason: z.string().max(500).optional(),
});

@Controller('delegations')
export class DelegationController {
  constructor(private readonly delegations: DelegationService) {}

  @Get()
  list() {
    return this.delegations.mine();
  }

  @Post()
  create(@Body() body: unknown) {
    return this.delegations.create(parseBody(createBody, body));
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Param('id', ParseUUIDPipe) id: string) {
    await this.delegations.revoke(id);
  }
}
