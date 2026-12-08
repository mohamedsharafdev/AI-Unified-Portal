import { Injectable, type OnModuleInit } from '@nestjs/common';
import { SubscriptionRegistry } from '../shared/events/subscription-registry';
import { ApprovalService } from './approval.service';

/** Absent approver: when a stage SLA is breached, add the stage's escalation approvers. */
@Injectable()
export class ApprovalConsumer implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly approvals: ApprovalService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: 'approval.escalation',
      eventTypes: ['sla.breached.v1'],
      handler: async (event) => {
        const p = event.payload as { scope?: string; stage_ref?: string | null };
        if (p.scope === 'stage' && p.stage_ref) await this.approvals.escalateStep(p.stage_ref);
      },
    });
  }
}
