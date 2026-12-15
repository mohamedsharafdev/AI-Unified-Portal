import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { localeOf } from '../shared/http/locale';
import { parseBody } from '../shared/http/validation';
import { BaseTaskService, type MyRequestsFilter } from './base-task.service';
import { Customer360Aggregator } from './customer-360';

const submitBody = z.object({ formData: z.record(z.string(), z.unknown()).optional() }).strict();
const draftBody = z.object({ formData: z.record(z.string(), z.unknown()), shortDescription: z.string().trim().min(1).max(160).optional() }).strict();
const listFilter = z.enum(['draft', 'open', 'completed', 'archived']);

@Controller()
export class TaskController {
  constructor(
    private readonly tasks: BaseTaskService,
    private readonly c360: Customer360Aggregator,
  ) {}

  /** Creates a request (or a draft) from a catalog service. */
  @Post('catalog/services/:code/requests')
  create(@Param('code') code: string, @Body() body: unknown) {
    return this.tasks.createRequest(code, body);
  }

  @Get('tasks/mine')
  mine(@Query('filter') filter = 'open', @Query('limit') limit?: string, @Query('after') after?: string) {
    return this.tasks.myRequests(parseBody(listFilter, filter) as MyRequestsFilter, limit ? Number(limit) : 50, after);
  }

  @Get('tasks/todo')
  todo(@Query('limit') limit?: string, @Query('after') after?: string) {
    return this.tasks.todo(limit ? Number(limit) : 50, after);
  }

  @Get('tasks/counters')
  counters() {
    return this.tasks.counters();
  }

  @Get('tasks/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @Headers('accept-language') lang?: string) {
    return this.tasks.get(id, localeOf(lang));
  }

  @Get('tasks/:id/children')
  children(@Param('id', ParseUUIDPipe) id: string, @Query('limit') limit?: string, @Query('after') after?: string) {
    return this.tasks.children(id, limit ? Number(limit) : 50, after);
  }

  @Get('tasks/:id/ancestors')
  ancestors(@Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.ancestors(id);
  }

  @Put('tasks/:id/draft')
  updateDraft(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseBody(draftBody, body);
    return this.tasks.updateDraft(id, b.formData, b.shortDescription);
  }

  /** My own marks on the item: { follow, star }. */
  @Get('tasks/:id/marks')
  marks(@Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.marks(id);
  }

  /** Flag it to follow up, or star it as a favourite (PUT sets, DELETE clears). */
  @Put('tasks/:id/marks/:kind')
  mark(@Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string) {
    return this.tasks.setMark(id, kind, true);
  }

  @Delete('tasks/:id/marks/:kind')
  unmark(@Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string) {
    return this.tasks.setMark(id, kind, false);
  }

  /** The signed-in person opened the item: Self portal no longer shows it as unread. */
  @Post('tasks/:id/seen')
  @HttpCode(204)
  async seen(@Param('id', ParseUUIDPipe) id: string) {
    await this.tasks.markSeen(id);
  }

  @Delete('tasks/:id/draft')
  @HttpCode(204)
  async discardDraft(@Param('id', ParseUUIDPipe) id: string) {
    await this.tasks.discardDraft(id);
  }

  @Post('tasks/:id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.tasks.submitDraft(id, parseBody(submitBody, body ?? {}).formData);
  }

  @Post('tasks/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.cancel(id);
  }

  @Get('customer-360/:kind/:id')
  customer360(@Param('kind') kind: string, @Param('id') id: string) {
    return this.c360.aggregate({ kind, id });
  }

  @Get('admin/classes')
  classes() {
    return this.tasks.classes();
  }
}
