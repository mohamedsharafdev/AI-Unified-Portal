import { Module } from '@nestjs/common';
import { StudioModule } from '../studio/public-api';
import { DirectorySyncService } from './directory-sync.service';
import { PeopleController } from './people.controller';
import { PhotoController } from './photo.controller';
import { PeopleService } from './people.service';

/** People, departments, groups and run-time roles, administered in the Studio (API process). */
@Module({ imports: [StudioModule], controllers: [PeopleController, PhotoController], providers: [PeopleService, DirectorySyncService], exports: [PeopleService, DirectorySyncService] })
export class PeopleModule {}

/** Scheduled directory sync (worker process). */
@Module({ providers: [DirectorySyncService], exports: [DirectorySyncService] })
export class PeopleWorkerModule {}
