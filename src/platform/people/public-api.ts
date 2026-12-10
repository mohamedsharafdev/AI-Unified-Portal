export { PeopleModule, PeopleWorkerModule } from './people.module';
export { PeopleService, type PersonRow } from './people.service';
export { DirectorySyncService, type DirectoryReader, type SyncCounts } from './directory-sync.service';
export { type DirectoryGroup, type DirectoryPerson, type DirectorySnapshot, GraphDirectoryClient } from './directory-client';
export { directoryHealth, type DirectoryRunSummary } from './directory-health';
