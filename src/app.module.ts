import { Module } from '@nestjs/common';
import { CaseWorkflowModule } from './modules/case-workflow/public-api';
import { CtsModule } from './modules/cts/public-api';
import { ApprovalModule } from './platform/approval/public-api';
import { AttachmentModule } from './platform/attachment/public-api';
import { CatalogModule } from './platform/catalog/public-api';
import { DelegationModule } from './platform/delegation/public-api';
import { DocumentsModule } from './platform/documents/public-api';
import { InsightsModule } from './platform/insights/public-api';
import { NotificationModule } from './platform/notification/public-api';
import { PeopleModule } from './platform/people/public-api';
import { ProfileModule } from './platform/profile/public-api';
import { RendererModule } from './platform/renderer/public-api';
import { AiModule } from './platform/ai/public-api';
import { SearchModule } from './platform/search/public-api';
import { SharedPlatformModule } from './platform/shared/shared.module';
import { SlaModule } from './platform/sla/public-api';
import { StudioModule } from './platform/studio/public-api';
import { TenantSettingsModule } from './platform/tenant-settings/public-api';
import { BaseTaskModule } from './platform/task/public-api';

/** HTTP API process. Type modules (Phase 4 onwards) are added here and register into the BaseTask registries. */
@Module({
  imports: [
    SharedPlatformModule,
    RendererModule,
    ApprovalModule,
    DelegationModule,
    SlaModule,
    NotificationModule,
    AttachmentModule,
    CatalogModule,
    BaseTaskModule,
    AiModule,
    SearchModule,
    ProfileModule,
    StudioModule,
    PeopleModule,
    InsightsModule,
    TenantSettingsModule,
    DocumentsModule,
    CaseWorkflowModule,
    CtsModule,
  ],
})
export class AppModule {}
