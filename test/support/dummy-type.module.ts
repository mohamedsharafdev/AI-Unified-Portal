import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { TaskTypeRegistry } from '../../src/platform/task/public-api';
import { DummyTypeHandler } from './dummy-type';

/** How a real type module plugs in: register its handler into the BaseTask registry at start-up. */
@Injectable()
class DummyTypeRegistrar implements OnModuleInit {
  constructor(private readonly types: TaskTypeRegistry) {}
  onModuleInit(): void {
    this.types.register(new DummyTypeHandler());
  }
}

@Module({ providers: [DummyTypeRegistrar] })
export class DummyTypeModule {}
