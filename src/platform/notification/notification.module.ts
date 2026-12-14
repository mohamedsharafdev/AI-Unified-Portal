import { Module } from '@nestjs/common';
import { CHANNEL_ADAPTERS, SmtpChannel, TeamsChannel } from './channels';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationConsumer } from './notification.consumer';
import { NotificationAdminService } from './notification-admin.service';
import { NotificationController, NotificationReadController, NotificationStudioController } from './notification.controller';
import { NotificationReadService } from './notification-read.service';
import { NotificationService } from './notification.service';

@Module({
  controllers: [NotificationController, NotificationStudioController, NotificationReadController],
  providers: [NotificationService, NotificationAdminService, NotificationReadService],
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
