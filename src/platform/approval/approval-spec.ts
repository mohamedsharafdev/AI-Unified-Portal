import { z } from 'zod';
import { compileCached, ExpressionError } from '../shared/expression/expression';

const uuid = z.string().uuid();

export const approverRuleSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user'), userId: uuid }),
  z.object({ type: z.literal('group'), groupId: uuid }),
  z.object({ type: z.literal('role'), role: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/) }),
  z.object({ type: z.literal('manager_of_requester') }),
  /** Head of the requester's department (from the directory, or set by hand in the Studio); the unit above when the requester heads it. */
  z.object({ type: z.literal('department_head') }),
  /** A user picked in the form (e.g. "line manager" field). */
  z.object({ type: z.literal('field_user'), field: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/) }),
]);
export type ApproverRule = z.infer<typeof approverRuleSchema>;

/**
 * A routing rule: when its condition holds for the request, these approvers take the
 * stage instead of the stage's own (which then act as "Otherwise"). Rules are tried in
 * order and the first match wins. `when` is the expression the engine runs; `match` is
 * the plain "field / operator / values" the Studio built it from, kept so it can be edited.
 */
export const routeSchema = z.object({
  when: z.string().min(1).max(2000),
  match: z
    .object({
      field: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
      op: z.enum(['in', 'not_in', 'eq', 'gt', 'gte', 'lt', 'lte', 'contains']),
      values: z.array(z.union([z.string().max(300), z.number()])).min(1).max(100),
    })
    .optional(),
  approvers: z.array(approverRuleSchema).min(1),
});
export type RouteSpec = z.infer<typeof routeSchema>;

export const stageSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  name: z.string().min(1).max(200),
  /** Arabic name, shown to Arabic users (English name otherwise). */
  nameAr: z.string().min(1).max(200).optional(),
  approvers: z.array(approverRuleSchema).min(1),
  /** Routing rules tried before `approvers` (see routeSchema); `approvers` is the "Otherwise". */
  routes: z.array(routeSchema).max(30).optional(),
  /** any: first approval closes the stage; all: every approver must approve. */
  rule: z.enum(['any', 'all']).default('any'),
  /** Safe expression over the request context; the stage is skipped when false. */
  condition: z.string().max(2000).optional(),
  commentRequired: z
    .object({ approve: z.boolean().default(false), reject: z.boolean().default(true), return: z.boolean().default(true) })
    .default({ approve: false, reject: true, return: true }),
  /** After "return to requester": restart from the first stage, or resume at this stage. */
  onReturn: z.enum(['restart', 'resume']).default('restart'),
  /** Pause the request SLA while it waits for the requester. */
  pauseSlaOnReturn: z.boolean().default(true),
  /** Stage SLA in business minutes (tenant default calendar). */
  slaMinutes: z.number().int().min(1).max(525_600).optional(),
  /** A named deadline from the Studio library (app.sla_policy); when set it gives the time, warning and escalation. */
  slaPolicyId: z.string().uuid().optional(),
  /** Approvers added when the stage SLA is breached. */
  escalation: z.object({ approvers: z.array(approverRuleSchema).min(1) }).optional(),
});
export type StageSpec = z.infer<typeof stageSchema>;

export const approvalSpecSchema = z
  .object({ stages: z.array(stageSchema).min(1).max(30) })
  .superRefine((spec, ctx) => {
    const keys = new Set<string>();
    spec.stages.forEach((s, i) => {
      if (keys.has(s.key)) ctx.addIssue({ code: 'custom', path: ['stages', i, 'key'], message: `duplicate stage key ${s.key}` });
      keys.add(s.key);
      if (s.condition) {
        try {
          compileCached(s.condition);
        } catch (e) {
          ctx.addIssue({ code: 'custom', path: ['stages', i, 'condition'], message: (e as ExpressionError).message });
        }
      }
      (s.routes ?? []).forEach((r, j) => {
        try {
          compileCached(r.when);
        } catch (e) {
          ctx.addIssue({ code: 'custom', path: ['stages', i, 'routes', j, 'when'], message: (e as ExpressionError).message });
        }
      });
    });
    if (spec.stages.every((s) => s.condition)) {
      ctx.addIssue({
        code: 'custom',
        path: ['stages'],
        message: 'at least one stage must be unconditional, or a request could finish without any approval',
      });
    }
  });
export type ApprovalSpec = z.infer<typeof approvalSpecSchema>;

export interface SpecIssue {
  path: string;
  message: string;
}

/** Structural validation plus "fields in use must exist" against the form's field keys. */
export function validateSpec(raw: unknown, formFieldKeys?: ReadonlySet<string>): { spec?: ApprovalSpec; issues: SpecIssue[] } {
  const parsed = approvalSpecSchema.safeParse(raw);
  if (!parsed.success) {
    return { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) };
  }
  const issues: SpecIssue[] = [];
  if (formFieldKeys) {
    parsed.data.stages.forEach((s, i) => {
      if (s.condition) {
        for (const f of compileCached(s.condition).fields) {
          if (!formFieldKeys.has(f) && !CONTEXT_BUILTINS.has(f)) {
            issues.push({ path: `stages.${i}.condition`, message: `field '${f}' is not on the form` });
          }
        }
      }
      (s.routes ?? []).forEach((r, j) => {
        for (const f of compileCached(r.when).fields) {
          if (!formFieldKeys.has(f) && !CONTEXT_BUILTINS.has(f)) issues.push({ path: `stages.${i}.routes.${j}.when`, message: `field '${f}' is not on the form` });
        }
      });
      for (const [j, a] of [...s.approvers, ...(s.routes ?? []).flatMap((r) => r.approvers), ...(s.escalation?.approvers ?? [])].entries()) {
        if (a.type === 'field_user' && !formFieldKeys.has(a.field)) {
          issues.push({ path: `stages.${i}.approvers.${j}`, message: `field '${a.field}' is not on the form` });
        }
      }
    });
  }
  return issues.length ? { issues } : { spec: parsed.data, issues };
}

/**
 * Which approvers take a stage for this request: the first routing rule whose condition
 * holds (route = its index), or the stage's own approvers (route = null, "Otherwise").
 * A rule whose condition cannot be evaluated (e.g. a missing number) does not match.
 */
export function routeFor(stage: StageSpec, context: Record<string, unknown>): { route: number | null; approvers: ApproverRule[] } {
  for (const [i, r] of (stage.routes ?? []).entries()) {
    try {
      if (compileCached(r.when).test(context)) return { route: i, approvers: r.approvers };
    } catch {
      // not a match
    }
  }
  return { route: null, approvers: stage.approvers };
}

/** Names always available to conditions besides form fields. */
export const CONTEXT_BUILTINS = new Set(['requester', 'priority', 'company_id']);

/** The frozen, resolved form of a stage stored in approval_instance.approval_snapshot. */
export interface SnapshotStage {
  index: number;
  key: string;
  name: string;
  nameAr?: string;
  rule: 'any' | 'all';
  approvers: string[];
  escalationApprovers: string[];
  commentRequired: { approve: boolean; reject: boolean; return: boolean };
  onReturn: 'restart' | 'resume';
  pauseSlaOnReturn: boolean;
  slaMinutes: number | null;
  /** When the stage deadline warns, as a share of its time (75 when absent). */
  slaWarningPercent?: number;
  /** The named deadline the stage used, for display. */
  slaPolicyName?: string;
  /** After the deadline: remind again every N minutes, up to slaMaxReminders times. */
  slaRemindEveryMinutes?: number;
  slaMaxReminders?: number;
}

export interface ApprovalSnapshot {
  stages: SnapshotStage[];
  skipped: string[];
}
