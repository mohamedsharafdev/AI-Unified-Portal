import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SubscriptionRegistry } from '../shared/events/subscription-registry';
import { DocumentsService } from './documents.service';

export const DOCUMENTS_CONSUMER = 'documents.generate';

/** Makes a request's documents when its approval ends approved. */
@Injectable()
export class DocumentsConsumer implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: DOCUMENTS_CONSUMER,
      eventTypes: ['approval.completed.v1'],
      concurrency: 2,
      handler: async (event) => {
        if (event.payload.outcome !== 'approved') return;
        await this.documents.generateForTask(String(event.payload.task_id ?? event.aggregateId));
      },
    });
  }
}
