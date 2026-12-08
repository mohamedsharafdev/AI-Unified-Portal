import { Body, Controller, Post } from '@nestjs/common';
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
