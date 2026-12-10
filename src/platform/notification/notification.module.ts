import { Module } from '@nestjs/common';
import { CHANNEL_ADAPTERS, SmtpChannel, TeamsChannel } from './channels';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationConsumer } from './notification.consumer';
import { NotificationAdminService } from './notification-admin.service';
import { NotificationController, NotificationStudioController } from './notification.controller';
import { NotificationService } from './notification.service';

@Module({
  controllers: [NotificationController, NotificationStudioController],
  providers: [NotificationService, NotificationAdminService],
  exports: [NotificationService, NotificationAdminService],
})
export class NotificationModule {}

@Module({
  providers: [
    NotificationService,
    NotificationConsumer,
    SmtpChannel,
    TeamsChannel,
    { provide: CHANNEL_ADAPTERS, useFactory: (teams: TeamsChannel) => (teams.enabled ? [teams] : []), inject: [TeamsChannel] },
    NotificationDeliveryService,
  ],
  exports: [NotificationService, NotificationDeliveryService],
})
export class NotificationWorkerModule {}
