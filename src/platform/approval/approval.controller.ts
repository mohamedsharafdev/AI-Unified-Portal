import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { notFound } from '../shared/errors/domain-error';
import { parseBody } from '../shared/http/validation';
import { ApprovalService } from './approval.service';

const decisionBody = z.object({
  stepId: z.string().uuid(),
  decision: z.enum(['approve', 'reject', 'return', 'reassign', 'comment']),
  comment: z.string().max(4000).optional(),
  reassignTo: z.string().uuid().optional(),
});
const resubmitBody = z.object({ context: z.record(z.string(), z.unknown()).optional() });

@Controller('workflows')
export class ApprovalController {
  constructor(private readonly approvals: ApprovalService) {}

  @Get('inbox')
  inbox(@Query('limit') limit?: string, @Query('afterOpenedAt') afterOpenedAt?: string, @Query('afterStepId') afterStepId?: string) {
    const after = afterOpenedAt && afterStepId ? { openedAt: afterOpenedAt, stepId: afterStepId } : undefined;
    return this.approvals.inbox(limit ? Number(limit) : 50, after);
  }

  @Get(':taskId')
  async get(@Param('taskId', ParseUUIDPipe) taskId: string) {
    const r = await this.approvals.forTask(taskId);
    if (!r) throw notFound('Approval');
    return { ...r, myPendingStep: await this.approvals.myPendingStep(taskId) };
  }

  @Post(':taskId/decisions')
  @HttpCode(200)
  decide(@Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: unknown) {
    const b = parseBody(decisionBody, body);
    return this.approvals.decide({ taskId, ...b });
  }

  @Post(':taskId/resubmit')
  @HttpCode(200)
  resubmit(@Param('taskId', ParseUUIDPipe) taskId: string, @Body() body: unknown) {
    return this.approvals.resubmit(taskId, parseBody(resubmitBody, body).context);
  }

  @Post(':taskId/cancel')
  @HttpCode(200)
  async cancel(@Param('taskId', ParseUUIDPipe) taskId: string) {
    await this.approvals.cancel(taskId);
    return { cancelled: true };
  }
}
