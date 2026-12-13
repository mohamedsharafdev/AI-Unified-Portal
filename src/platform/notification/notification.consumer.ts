import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SubscriptionRegistry } from '../shared/events/subscription-registry';
import { NOTIFIABLE_EVENTS, NotificationService, STUDIO_REVIEW_EVENTS } from './notification.service';

@Injectable()
export class NotificationConsumer implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: 'notification.planner',
      eventTypes: NOTIFIABLE_EVENTS,
      handler: async (event) => {
        await this.notifications.planForEvent(event);
      },
    });
    this.registry.register({
      consumer: 'notification.studio',
      eventTypes: STUDIO_REVIEW_EVENTS,
      handler: async (event) => {
        await this.notifications.planStudioEvent(event);
      },
    });
  }
}
