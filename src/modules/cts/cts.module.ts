import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { allowDeadlinesByPriority } from '../../platform/sla/public-api';
import { TaskTypeRegistry } from '../../platform/task/public-api';
import { CTS_DELIVERY } from './constants';
import { CtsDavController } from './cts-dav.controller';
import { CtsController } from './cts.controller';
import { CtsCorrespondenceHandler, CtsDeliveryHandler } from './cts.handler';
import { CtsService } from './cts.service';
import { CtsWordService } from './cts-word.service';
import { CtsMemoService } from './cts-memo.service';
import { CtsLifecycle, deliveryTakesPriorityDeadline } from './cts.lifecycle';
import { CtsVerifyController, CtsVerifyService } from './cts-verify';

@Injectable()
class CtsRegistrar implements OnModuleInit {
  constructor(
    private readonly types: TaskTypeRegistry,
    private readonly correspondence: CtsCorrespondenceHandler,
    private readonly delivery: CtsDeliveryHandler,
  ) {}
  onModuleInit(): void {
    this.types.register(this.correspondence);
    this.types.register(this.delivery);
    // A copy sent for action takes the deadline set for the memo's priority, unless the author gave a due date.
    allowDeadlinesByPriority(CTS_DELIVERY, deliveryTakesPriorityDeadline);
  }
}

/** CTS (correspondence) in the API process: the two task types and the reads for shared screens. */
@Module({
  controllers: [CtsController, CtsDavController, CtsVerifyController],
  providers: [CtsCorrespondenceHandler, CtsDeliveryHandler, CtsRegistrar, CtsService, CtsWordService, CtsMemoService, CtsVerifyService],
})
export class CtsModule {}

/** CTS in the worker: the task types and the memo lifecycle (approval, reference, deliveries). */
@Module({
  providers: [CtsCorrespondenceHandler, CtsDeliveryHandler, CtsRegistrar, CtsLifecycle],
})
export class CtsWorkerModule {}
