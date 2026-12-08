import { Module } from '@nestjs/common';
import { SharedPlatformModule } from './platform/shared/shared.module';

@Module({ imports: [SharedPlatformModule] })
export class AppModule {}
