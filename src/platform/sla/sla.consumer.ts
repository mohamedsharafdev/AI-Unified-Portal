import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DomainEvent } from '../shared/events/domain-event';
import { SubscriptionRegistry } from '../shared/events/subscription-registry';
import { SlaService } from './sla.service';

const TERMINAL_MET = new Set(['resolved', 'closed']);

/**
 * Drives timers from versioned events only. Runs with concurrency 1 so a
 * task's events are applied in outbox order; handlers are also written to be
 * safe when a retried event arrives late (unique timers, tombstones).
 */
@Injectable()
export class SlaConsumer implements OnModuleInit {
  constructor(
    private readonly registry: SubscriptionRegistry,
    private readonly sla: SlaService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      consumer: 'sla.timers',
      concurrency: 1,
      eventTypes: [
        'task.created.v1',
        'task.state_changed.v1',
        'approval.step_opened.v1',
        'approval.step_closed.v1',
        'approval.returned.v1',
        'approval.resubmitted.v1',
      ],
      handler: (event) => this.handle(event),
    });
  }

  async handle(event: DomainEvent): Promise<void> {
    const p = event.payload as Record<string, unknown>;
    const at = new Date(event.occurredAt);
    switch (event.type) {
      case 'task.created.v1':
        if (p.state === 'draft') return;
        await this.sla.startTaskTimer({
          taskId: p.task_id as string,
          sysClassName: p.sys_class_name as string,
          priority: p.priority as number,
          companyId: p.company_id as string,
          startedAt: at,
        });
        return;
      case 'task.state_changed.v1': {
        const taskId = p.task_id as string;
        const from = p.from_state as string;
        const to = p.to_state as string;
        if (from === 'draft') {
          await this.sla.startTaskTimer({
            taskId,
            sysClassName: p.sys_class_name as string,
            priority: p.priority as number,
            companyId: p.company_id as string,
            startedAt: at,
          });
          return;
        }
        if (to === 'cancelled') return this.sla.stopTaskTimer(taskId, 'cancelled');
        if (TERMINAL_MET.has(to)) return this.sla.stopTaskTimer(taskId, 'met');
        const pauseStates = await this.sla.pauseStatesFor(taskId);
        if (pauseStates.includes(to) && !pauseStates.includes(from)) await this.sla.pause(taskId, `state ${to}`, at);
        else if (pauseStates.includes(from) && !pauseStates.includes(to)) await this.sla.resume(taskId, at);
        return;
      }
      case 'approval.step_opened.v1':
        if (typeof p.sla_minutes === 'number') {
          await this.sla.startStageTimer({
            taskId: p.task_id as string,
            stepId: p.step_id as string,
            targetMinutes: p.sla_minutes,
            warningPercent: typeof p.sla_warning_percent === 'number' ? p.sla_warning_percent : undefined,
            remindEveryMinutes: typeof p.sla_remind_every_minutes === 'number' ? p.sla_remind_every_minutes : null,
            maxReminders: typeof p.sla_max_reminders === 'number' ? p.sla_max_reminders : 0,
            approvers: Array.isArray(p.approvers) ? (p.approvers as string[]) : [],
            startedAt: at,
          });
        }
        return;
      case 'approval.step_closed.v1':
        // has_sla is absent on events emitted before it existed: treat those as timed (stop is idempotent).
        if (p.has_sla === false) return;
        await this.sla.stopStageTimer(p.task_id as string, p.step_id as string);
        return;
      case 'approval.returned.v1':
        if (p.pause_sla) await this.sla.pause(p.task_id as string, 'returned to requester', at);
        return;
      case 'approval.resubmitted.v1':
        if (p.pause_sla) await this.sla.resume(p.task_id as string, at);
        return;
      default:
        return;
    }
  }
}
