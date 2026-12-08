import { Global, Module } from '@nestjs/common';
import { EventConsumerHost } from './event-consumer-host.service';
import { OutboxRelayService } from './outbox-relay.service';
import { RedisService } from './redis.service';
import { SubscriptionRegistry } from './subscription-registry';

@Global()
@Module({
  providers: [RedisService, SubscriptionRegistry, OutboxRelayService, EventConsumerHost],
  exports: [RedisService, SubscriptionRegistry, OutboxRelayService, EventConsumerHost],
})
export class EventsModule {}
