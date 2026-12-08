import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SubscriptionRegistry } from '../shared/events/subscription-registry';
import { NOTIFIABLE_EVENTS, NotificationService } from './notification.service';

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
  }
}
