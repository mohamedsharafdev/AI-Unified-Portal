import { Module } from '@nestjs/common';
import { SlaModule } from '../sla/public-api';
import { PublicBrandingController, TenantSettingsController } from './tenant-settings.controller';
import { TenantSettingsService } from './tenant-settings.service';

/** Organisation settings (name, logo, colour, domain, working week, holidays) and the public branding endpoints. */
@Module({ imports: [SlaModule], controllers: [TenantSettingsController, PublicBrandingController], providers: [TenantSettingsService], exports: [TenantSettingsService] })
export class TenantSettingsModule {}
