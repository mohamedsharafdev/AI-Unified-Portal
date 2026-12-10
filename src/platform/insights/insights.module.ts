import { Global, Module } from '@nestjs/common';
import { PeopleModule } from '../people/public-api';
import { InsightsController } from './insights.controller';
import { InsightsService } from './insights.service';
import { ReportRegistry } from './report-registry';

/** The report registry. Global: one registry that modules register their reports into. */
@Global()
@Module({ providers: [ReportRegistry], exports: [ReportRegistry] })
export class InsightsCoreModule {}

/** Dashboard, reports and activity log in the Studio (API process). */
@Module({ imports: [InsightsCoreModule, PeopleModule], controllers: [InsightsController], providers: [InsightsService] })
export class InsightsModule {}
