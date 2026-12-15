import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { invalid, notFound } from '../shared/errors/domain-error';
import { parseBody } from '../shared/http/validation';
import { ApprovalService } from './approval.service';

const decisionBody = z.object({
  stepId: z.string().uuid(),
  decision: z.enum(['approve', 'reject', 'return', 'reassign', 'comment']),
  comment: z.string().max(4000).optional(),
  reassignTo: z.string().uuid().optional(),
});
const resubmitBody = z.object({ context: z.record(z.string(), z.unknown()).optional() });

function validTimeZone(tz: string | undefined): string {
  if (!tz) return 'UTC';
  try {
    return new Intl.DateTimeFormat('en', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    throw invalid('invalid_time_zone', 'tz must be an IANA time zone, such as Asia/Dubai');
  }
}

@Controller('workflows')
export class ApprovalController {
  constructor(private readonly approvals: ApprovalService) {}

  /** Studio admins and auditors: the approval flows a person appears in, and at which stages. */
  @Get('matrices/person/:userId')
  matricesOfPerson(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.approvals.matricesOfPerson(userId);
  }

  @Get('inbox')
  inbox(@Query('limit') limit?: string, @Query('afterOpenedAt') afterOpenedAt?: string, @Query('afterStepId') afterStepId?: string) {
    const after = afterOpenedAt && afterStepId ? { openedAt: afterOpenedAt, stepId: afterStepId } : undefined;
    return this.approvals.inbox(limit ? Number(limit) : 50, after);
  }

  /** The current user's decisions for the home page; tz is an IANA time zone (days are counted in it). */
  @Get('my-decisions')
  myDecisions(@Query('tz') tz?: string) {
    return this.approvals.myDecisions(validTimeZone(tz));
  }

  /** Everything the current user approved, rejected or returned, with where each request stands now. */
  @Get('my-actions')
  myActions(@Query('filter') filter?: string, @Query('limit') limit?: string) {
    const f = filter === 'open' || filter === 'closed' ? filter : 'all';
    return this.approvals.myActions(f, limit ? Number(limit) || 50 : 50);
  }

  /** Ids of the current user's requests that were sent back to them for changes. */
  @Get('returned-to-me')
  returnedToMe() {
    return this.approvals.returnedToMe();
  }

  /**
   * Several requests' approvals in one call (lists show where each request stands): ids is a
   * comma-separated list of up to 50 task ids; a request without an approval, or one the user may
   * not see, comes back as null.
   */
  @Get('by-tasks')
  async byTasks(@Query('ids') ids?: string) {
    const list = [...new Set((ids ?? '').split(',').filter(Boolean))];
    const uuid = z.string().uuid();
    if (list.length > 50 || list.some((id) => !uuid.safeParse(id).success)) throw invalid('invalid_ids', 'ids must be up to 50 task ids, comma-separated');
    const out: Record<string, unknown> = {};
    for (const id of list) {
      const r = await this.approvals.forTask(id);
      out[id] = r ? { ...r, myPendingStep: await this.approvals.myPendingStep(id) } : null;
    }
    return out;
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
