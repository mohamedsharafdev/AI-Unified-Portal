import { Module } from '@nestjs/common';
import { SmtpChannel } from './channels';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationConsumer } from './notification.consumer';
import { NotificationController } from './notification.controller';
import { NotificationService } from './notification.service';

@Module({ controllers: [NotificationController], providers: [NotificationService], exports: [NotificationService] })
export class NotificationModule {}

@Module({
  providers: [NotificationService, NotificationConsumer, SmtpChannel, NotificationDeliveryService],
  exports: [NotificationService, NotificationDeliveryService],
})
export class NotificationWorkerModule {}
