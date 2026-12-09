import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../shared/http/validation';
import { NotificationAdminService } from './notification-admin.service';
import { NotificationService } from './notification.service';

@Controller('admin/notification-templates')
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  /** Requires role platform.notification_admin (enforced by RLS on the template tables). */
  @Post()
  async create(@Body() body: unknown) {
    return { id: await this.notifications.createTemplate(body) };
  }
}

/** Notification templates and the delivery log in the Studio (/api/v1/studio/notifications). */
@Controller('studio/notifications')
export class NotificationStudioController {
  constructor(private readonly admin: NotificationAdminService) {}

  @Get('templates')
  list() {
    return this.admin.list();
  }

  @Get('catalog')
  catalog() {
    return this.admin.catalog();
  }

  @Get('templates/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.get(id);
  }

  @Post('templates')
  create(@Body() body: unknown) {
    return this.admin.create(body);
  }

  @Put('templates/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.admin.update(id, body);
  }

  @Put('templates/:id/active')
  active(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.admin.setActive(id, parseBody(z.object({ active: z.boolean() }).strict(), body).active);
  }

  @Post('preview')
  preview(@Body() body: unknown) {
    return this.admin.preview(body);
  }

  @Get('log')
  log(@Query('status') status?: string, @Query('limit') limit?: string) {
    return this.admin.log({ status: status || undefined, limit: limit ? Number(limit) : undefined });
  }
}
