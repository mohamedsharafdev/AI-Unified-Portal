import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SubscriptionRegistry } from '../shared/events/subscription-registry';
import { AttachmentService } from './attachment.service';

@Injectable()
export class AttachmentConsumer implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly attachments: AttachmentService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: 'attachment.scanner',
      eventTypes: ['attachment.uploaded.v1'],
      concurrency: 2,
      handler: async (event) => {
        await this.attachments.scan(event.payload.attachment_id as string);
      },
    });
  }
}
