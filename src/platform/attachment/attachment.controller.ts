import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { AttachmentService } from './attachment.service';

@Controller()
export class AttachmentController {
  constructor(private readonly attachments: AttachmentService) {}

  @Post('tasks/:taskId/attachments')
  request(@Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: unknown) {
    return this.attachments.requestUpload(taskId, body);
  }

  @Get('tasks/:taskId/attachments')
  list(@Param('taskId', ParseUUIDPipe) taskId: string) {
    return this.attachments.list(taskId);
  }

  @Post('attachments/:id/complete')
  @HttpCode(200)
  complete(@Param('id', ParseUUIDPipe) id: string) {
    return this.attachments.completeUpload(id);
  }

  @Get('attachments/:id/link')
  link(@Param('id', ParseUUIDPipe) id: string) {
    return this.attachments.downloadLink(id);
  }
}
