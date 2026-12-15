import { Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { emitEvent, isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { compileCached } from '../shared/expression/expression';
import {
  type ApprovalSnapshot,
  type ApprovalSpec,
  type ApproverRule,
  approverRuleSchema,
  type SnapshotStage,
  routeFor,
  type SpecIssue,
  validateSpec,
} from './approval-spec';

/** A named deadline in the Studio's shared library (app.sla_policy). */
export interface SlaPolicyView {
  id: string;
  name: string;
  nameAr: string | null;
  targetMinutes: number;
  warningPercent: number;
  /** Approver rules added when the deadline passes; null = a reminder only. */
  escalation: ApproverRule[] | null;
  /** After the deadline passes: remind again every N minutes, up to maxReminders times (null and 0: no reminders). */
  remindEveryMinutes: number | null;
  maxReminders: number;
  active: boolean;
  /** Published approvals with a stage that uses it. */
  usedBy: { code: string; name: string }[];
  version: number;
}

export const slaPolicyInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    nameAr: z.string().trim().min(1).max(100).nullable().optional(),
    targetMinutes: z.number().int().min(1).max(525_600),
    warningPercent: z.number().int().min(1).max(99).default(75),
    escalation: z.array(approverRuleSchema).min(1).max(10).nullable().default(null),
    remindEveryMinutes: z.number().int().min(15).max(10_080).nullable().default(null),
    maxReminders: z.number().int().min(0).max(10).default(0),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((p) => (p.remindEveryMinutes === null) === (p.maxReminders === 0), {
    message: 'Give both how often to remind and how many times, or neither',
    path: ['maxReminders'],
  });
export type SlaPolicyInput = z.infer<typeof slaPolicyInput>;

interface SlaPolicyRow {
  id: string;
  name: string;
  name_ar: string | null;
  target_minutes: number;
  warning_percent: number;
  escalation: ApproverRule[] | null;
  remind_every_minutes: number | null;
  max_reminders: number;
  active: boolean;
  version: number;
}

/** Which named deadline each priority takes when a stage has no time of its own. */
export const priorityDeadlinesInput = z
  .array(z.object({ priority: z.number().int().min(1).max(5), slaPolicyId: z.string().uuid().nullable() }).strict())
  .max(5);
export type PriorityDeadlinesInput = z.infer<typeof priorityDeadlinesInput>;

export interface DefinitionVersionView {
  id: string;
  definitionId: string;
  code: string;
  name: string;
  appCode: string | null;
  /** A shared approval scenario: any app and any service may link to it. */
  shared: boolean;
  versionNo: number;
  status: 'draft' | 'published' | 'retired';
  spec: ApprovalSpec;
  createdBy: string;
  publishedBy: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export interface DryRunResult {
  stages: { key: string; name: string; nameAr?: string; applies: boolean; approvers: string[]; slaMinutes: number | null; conditionError?: string; route?: number | null }[];
  problems: string[];
}

interface DefinitionVersionRow {
  id: string;
  definition_id: string;
  code: string;
  name: string;
  app_code: string | null;
  shared: boolean;
  version_no: number;
  status: DefinitionVersionView['status'];
  spec: ApprovalSpec;
  created_by: string;
  published_by: string | null;
  created_at: Date;
  published_at: Date | null;
}

const DEFINITION_VERSION_SQL = `
  SELECT v.id, v.definition_id, d.code, d.name, d.app_code, d.shared, v.version_no, v.status, v.spec, v.created_by, v.published_by, v.created_at, v.published_at
    FROM app.approval_definition_version v JOIN app.approval_definition d ON d.tenant_id = v.tenant_id AND d.id = v.definition_id`;

function definitionVersionView(r: DefinitionVersionRow): DefinitionVersionView {
  return {
    id: r.id,
    definitionId: r.definition_id,
    code: r.code,
    name: r.name,
    appCode: r.app_code,
    shared: r.shared,
    versionNo: r.version_no,
    status: r.status,
    spec: r.spec,
    createdBy: r.created_by,
    publishedBy: r.published_by,
    createdAt: r.created_at.toISOString(),
    publishedAt: r.published_at?.toISOString() ?? null,
  };
}

export type Decision = 'approve' | 'reject' | 'return' | 'reassign' | 'comment';

export interface StartApprovalInput {
  taskId: string;
  definitionVersionId: string;
  requesterId: string;
  /** Request data the conditions and field_user approvers read (form data and builtins). */
  context: Record<string, unknown>;
}

export interface DecideInput {
  taskId: string;
  stepId: string;
  decision: Decision;
  comment?: string;
  reassignTo?: string;
}

interface InstanceRow {
  id: string;
  tenant_id: string;
  task_id: string;
  requester_id: string;
  state: 'running' | 'returned' | 'approved' | 'rejected' | 'cancelled';
  current_stage: number;
  round: number;
  approval_snapshot: ApprovalSnapshot;
  version: number;
}

interface StepRow {
  id: string;
  stage_index: number;
  stage_key: string;
  round: number;
  rule: 'any' | 'all';
  state: string;
}

export interface InboxItem {
  stepId: string;
  taskId: string;
  number: string | null;
  shortDescription: string;
  sysClassName: string;
  stageKey: string;
  /** Stage name from the frozen snapshot of the request's approval. */
  stageName: string;
  stageNameAr: string | null;
  openedAt: string;
  onBehalfOf: string | null;
  /** Who made the request. */
  requestedBy: string;
  priority: number;
  /** The stage's deadline (stage SLA); all null when the stage has none. */
  slaStartedAt: string | null;
  slaWarningAt: string | null;
  slaDueAt: string | null;
  /** Not opened by the signed-in person since it reached them. */
  unread: boolean;
}

/** One decision the current user took, with where the request stands now (GET /workflows/my-actions). */
export interface MyAction {
  decisionId: string;
  decision: 'approve' | 'reject' | 'return';
  comment: string;
  decidedAt: string;
  stageName: string;
  stageNameAr: string | null;
  taskId: string;
  number: string | null;
  title: string;
  requester: string;
  /** running: still moving; approved / rejected: finished; returned: back with the requester. */
  outcome: 'running' | 'approved' | 'rejected' | 'returned' | 'cancelled';
  currentStageName: string | null;
  currentStageNameAr: string | null;
  closedAt: string | null;
}

/** The current user's own decisions, for the home page: per day for the last 7 days, and this month's on-time share. */
export interface MyDecisions {
  /** Oldest first, 7 entries ending today (in the given time zone). */
  days: { date: string; count: number }[];
  month: {
    decided: number;
    /** Decisions on a stage with a deadline, and how many of those were made by the deadline. */
    withDeadline: number;
    onTime: number;
  };
}

/**
 * Approval engine. Works on task_id only and never reads type tables.
 * Definitions are versioned; an instance pins its version and freezes the
 * resolved approvers at submit (approval_snapshot). All writes happen in the
 * caller's transaction; integrity rules (separation of duties, approver
 * membership, delegation validity) are re-checked by database triggers.
 */
/**
 * A task type's check before a decision is recorded (extension point). The engine
 * stays type-agnostic: it looks up the task's class and calls the guard registered
 * for it, e.g. "fields this stage must fill are filled". Return problems to refuse.
 */
export interface DecisionGuard {
  readonly sysClassName: string;
  check(input: { taskId: string; stageKey: string; decision: Decision }): Promise<{ field: string; message: string }[]>;
}

export interface PersonVia {
  /** How the person gets the stage: named, through a group or a role, or by position. */
  type: 'user' | 'group' | 'role' | 'manager' | 'department_head';
  /** The group or role name; for manager, how many people report to them. */
  label: string | null;
}
export interface PersonMatrix {
  definitionId: string;
  code: string;
  name: string;
  versionNo: number;
  status: 'published' | 'draft';
  stages: { key: string; name: string; nameAr: string | null; where: 'stage' | 'route' | 'escalation'; via: PersonVia[] }[];
}
/** Where a person appears as an approver (GET /workflows/matrices/person/:userId). */
export interface PersonMatrices {
  matrices: PersonMatrix[];
  stageCount: number;
}

@Injectable()
export class DecisionGuardRegistry {
  private readonly guards = new Map<string, DecisionGuard>();
  register(g: DecisionGuard): void {
    if (this.guards.has(g.sysClassName)) throw new Error(`Decision guard already registered: ${g.sysClassName}`);
    this.guards.set(g.sysClassName, g);
  }
  get(sysClassName: string): DecisionGuard | undefined {
    return this.guards.get(sysClassName);
  }
}

@Injectable()
export class ApprovalService {
  constructor(@Optional() private readonly guards: DecisionGuardRegistry = new DecisionGuardRegistry()) {}

  // ---------------------------------------------------------------- definitions

  async createDefinitionVersion(code: string, name: string, spec: unknown, appCode?: string | null, shared = false): Promise<{ definitionId: string; versionId: string; versionNo: number }> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const check = validateSpec(spec);
    if (!check.spec) throw invalid('approval_spec_invalid', 'Approval definition is not valid', check.issues);
    const def = await tx.query<{ id: string }>(
      // A shared scenario stays shared (owned by no app); any other definition keeps its first app.
      `INSERT INTO app.approval_definition (tenant_id, code, name, app_code, shared) VALUES ($1, $2, $3, CASE WHEN $5 THEN NULL ELSE $4 END, $5)
       ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name,
         app_code = CASE WHEN app.approval_definition.shared THEN NULL ELSE coalesce(app.approval_definition.app_code, EXCLUDED.app_code) END
       RETURNING id`,
      [tenantId, code, name, appCode ?? null, shared],
    );
    const definitionId = def.rows[0]!.id;
    const v = await tx.query<{ id: string; version_no: number }>(
      `INSERT INTO app.approval_definition_version (tenant_id, definition_id, version_no, spec, created_by)
       SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4 FROM app.approval_definition_version
        WHERE tenant_id = $1 AND definition_id = $2
       RETURNING id, version_no`,
      [tenantId, definitionId, JSON.stringify(check.spec), userId],
    );
    return { definitionId, versionId: v.rows[0]!.id, versionNo: v.rows[0]!.version_no };
  }

  /** Maker-checker: the database refuses a publisher who created the version. */
  async publishDefinitionVersion(versionId: string): Promise<void> {
    await this.publishAs(versionId, this.ctx().userId);
  }

  private async publishAs(versionId: string, userId: string | undefined): Promise<void> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    try {
      const r = await tx.query(
        `UPDATE app.approval_definition_version SET status = 'published', published_at = now(), published_by = $3
          WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`,
        [tenantId, versionId, userId],
      );
      if (r.rowCount === 0) throw notFound('Draft approval definition version');
    } catch (e) {
      if (isPgError(e, '23514', 'approval_definition_version_maker_checker_ck')) {
        throw forbidden('maker_checker', 'The author of a definition cannot publish it');
      }
      throw e;
    }
  }

  /** Replaces the spec of a draft version (Studio editing). Published versions are frozen by the database. */
  async updateDraftVersion(versionId: string, spec: unknown, name?: string): Promise<void> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const check = validateSpec(spec);
    if (!check.spec) throw invalid('approval_spec_invalid', 'Approval definition is not valid', check.issues);
    const r = await tx.query<{ definition_id: string }>(
      `UPDATE app.approval_definition_version SET spec = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'draft' RETURNING definition_id`,
      [tenantId, versionId, JSON.stringify(check.spec)],
    );
    if (!r.rows[0]) throw notFound('Draft approval definition version');
    if (name) await tx.query(`UPDATE app.approval_definition SET name = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, r.rows[0].definition_id, name]);
  }

  /** Deletes a draft version (published and retired versions are kept for ever). */
  async deleteDraftVersion(versionId: string): Promise<void> {
    const { tenantId } = this.ctx();
    const r = await currentTx().query(`DELETE FROM app.approval_definition_version WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`, [tenantId, versionId]);
    if (r.rowCount === 0) throw notFound('Draft approval definition version');
  }

  /**
   * Where one person appears as an approver: every approval flow (matrix) with a stage that names them
   * directly, through a group or role they hold, or by position (manager, department head). Studio admins
   * and auditors only. Published and draft versions are both shown, marked by status.
   */
  async matricesOfPerson(userId: string): Promise<PersonMatrices> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const ok = await tx.query<{ ok: boolean }>(`SELECT app.ctx_is_people_admin() OR (app.ctx_has_role('studio.auditor') AND app.studio_has_role('auditor', NULL, NULL)) AS ok`);
    if (!ok.rows[0]?.ok) throw forbidden('people_reader_required', 'Only Studio admins and auditors see people administration');
    const person = await tx.query<{ id: string }>(`SELECT id FROM app.app_user WHERE tenant_id = $1 AND id = $2 AND NOT is_system`, [tenantId, userId]);
    if (!person.rows[0]) throw notFound('Person');
    const groups = (
      await tx.query<{ id: string; name: string }>(
        `SELECT g.id, g.name FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
          WHERE m.tenant_id = $1 AND m.user_id = $2 AND g.active`,
        [tenantId, userId],
      )
    ).rows;
    const roles = new Set(
      (
        await tx.query<{ role: string }>(
          `SELECT g.role FROM app.app_role_grant g WHERE g.tenant_id = $1 AND g.user_id = $2
           UNION
           SELECT g.role FROM app.app_role_grant g JOIN app.app_group_member m ON m.tenant_id = g.tenant_id AND m.group_id = g.group_id
            WHERE g.tenant_id = $1 AND m.user_id = $2`,
          [tenantId, userId],
        )
      ).rows.map((r) => r.role),
    );
    const reports = Number(
      (await tx.query<{ n: string }>(`SELECT count(*) AS n FROM app.app_user WHERE tenant_id = $1 AND manager_id = $2 AND active`, [tenantId, userId])).rows[0]?.n ?? 0,
    );
    const heads = (
      await tx.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM app.org_unit WHERE tenant_id = $1 AND head_user_id = $2 AND active) AS ok`, [tenantId, userId])
    ).rows[0]?.ok;
    const groupName = new Map(groups.map((g) => [g.id, g.name]));
    const via = (r: ApproverRule): PersonVia | null => {
      switch (r.type) {
        case 'user':
          return r.userId === userId ? { type: 'user', label: null } : null;
        case 'group':
          return groupName.has(r.groupId) ? { type: 'group', label: groupName.get(r.groupId)! } : null;
        case 'role':
          return roles.has(r.role) ? { type: 'role', label: r.role } : null;
        case 'manager_of_requester':
          return reports > 0 ? { type: 'manager', label: String(reports) } : null;
        case 'department_head':
          return heads ? { type: 'department_head', label: null } : null;
        default:
          return null;
      }
    };
    const rows = (
      await tx.query<{ id: string; code: string; name: string; version_no: number; status: string; spec: ApprovalSpec }>(
        `SELECT d.id, d.code, d.name, v.version_no, v.status, v.spec
           FROM app.approval_definition d JOIN app.approval_definition_version v ON v.tenant_id = d.tenant_id AND v.definition_id = d.id
          WHERE d.tenant_id = $1 AND d.active AND v.status IN ('published', 'draft')
          ORDER BY d.name, v.version_no DESC`,
        [tenantId],
      )
    ).rows;
    // The published version counts; a draft only when it is newer, since that is what the next publish brings.
    const seen = new Map<string, number>();
    const matrices: PersonMatrix[] = [];
    for (const r of rows) {
      const stages: PersonMatrix['stages'] = [];
      for (const st of r.spec.stages ?? []) {
        const found: PersonMatrix['stages'] = [];
        const add = (where: PersonMatrix['stages'][number]['where'], rules: ApproverRule[] | undefined) => {
          const hits = (rules ?? []).map(via).filter((x): x is PersonVia => !!x);
          if (hits.length) found.push({ key: st.key, name: st.name, nameAr: st.nameAr ?? null, where, via: hits });
        };
        add('stage', st.approvers);
        (st.routes ?? []).forEach((rt) => add('route', rt.approvers));
        add('escalation', st.escalation?.approvers);
        stages.push(...found);
      }
      if (!stages.length) continue;
      const rank = r.status === 'published' ? 2 : 1;
      if ((seen.get(r.id) ?? 0) >= rank) continue;
      seen.set(r.id, rank);
      const at = matrices.findIndex((m) => m.definitionId === r.id);
      const entry: PersonMatrix = { definitionId: r.id, code: r.code, name: r.name, versionNo: r.version_no, status: r.status as 'published' | 'draft', stages };
      if (at >= 0) matrices[at] = entry;
      else matrices.push(entry);
    }
    return { matrices, stageCount: matrices.reduce((n, m) => n + m.stages.length, 0) };
  }

  /**
   * The newest published version of each active definition made in a Studio app (or shared), with
   * its stages: what an author can pick from. Shared flows are offered to every app.
   */
  async publishedFlows(appCode: string): Promise<{ versionId: string; definitionId: string; code: string; name: string; stages: { key: string; name: string; nameAr: string | null }[] }[]> {
    const { rows } = await currentTx().query<{ id: string; code: string; name: string; version_id: string; spec: ApprovalSpec }>(
      `SELECT DISTINCT ON (d.id) d.id, d.code, d.name, v.id AS version_id, v.spec
         FROM app.approval_definition d JOIN app.approval_definition_version v ON v.tenant_id = d.tenant_id AND v.definition_id = d.id
        WHERE d.tenant_id = $1 AND d.active AND v.status = 'published' AND (d.app_code = $2 OR d.shared)
        ORDER BY d.id, v.version_no DESC`,
      [this.ctx().tenantId, appCode],
    );
    return rows
      .map((r) => ({
        versionId: r.version_id,
        definitionId: r.id,
        code: r.code,
        name: r.name,
        stages: (r.spec.stages ?? []).map((st) => ({ key: st.key, name: st.name, nameAr: st.nameAr ?? null })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** One definition version with its definition (Studio, export, validation). */
  async getDefinitionVersion(versionId: string): Promise<DefinitionVersionView | null> {
    const { rows } = await currentTx().query<DefinitionVersionRow>(
      `${DEFINITION_VERSION_SQL} WHERE v.tenant_id = $1 AND v.id = $2`,
      [this.ctx().tenantId, versionId],
    );
    return rows[0] ? definitionVersionView(rows[0]) : null;
  }

  /** All versions of the definitions of an app (NULL app: definitions made outside the Studio), newest first. */
  async listDefinitionVersions(filter: { appCode?: string | null; code?: string }): Promise<DefinitionVersionView[]> {
    const { rows } = await currentTx().query<DefinitionVersionRow>(
      `${DEFINITION_VERSION_SQL}
        WHERE v.tenant_id = $1
          AND ($2::boolean IS FALSE OR d.app_code IS NOT DISTINCT FROM $3)
          AND ($4::text IS NULL OR d.code = $4)
        ORDER BY d.code, v.version_no DESC`,
      [this.ctx().tenantId, filter.appCode !== undefined, filter.appCode ?? null, filter.code ?? null],
    );
    return rows.map(definitionVersionView);
  }

  /** Republishes the content of an earlier version as a new version (rollback). Author of the copy is the original author. */
  async restoreDefinitionVersion(fromVersionId: string): Promise<string> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const src = await this.getDefinitionVersion(fromVersionId);
    if (!src || src.status === 'draft') throw notFound('Published approval definition version');
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.approval_definition_version (tenant_id, definition_id, version_no, spec, created_by)
       SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4 FROM app.approval_definition_version WHERE tenant_id = $1 AND definition_id = $2
       RETURNING id`,
      [tenantId, src.definitionId, JSON.stringify(src.spec), src.createdBy],
    );
    await this.publishAs(rows[0]!.id, userId);
    return rows[0]!.id;
  }

  /**
   * References a spec makes that cannot be checked by its shape: users and groups must
   * exist and be active, groups must have members, roles must be held by someone.
   * ("missing approvers" in the Studio's automatic validation.)
   */
  async checkReferences(spec: ApprovalSpec): Promise<SpecIssue[]> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const issues: SpecIssue[] = [];
    for (const [i, s] of spec.stages.entries()) {
      const rules = [
        ...s.approvers.map((a, j) => [`stages.${i}.approvers.${j}`, a] as const),
        ...(s.routes ?? []).flatMap((r, k) => r.approvers.map((a, j) => [`stages.${i}.routes.${k}.approvers.${j}`, a] as const)),
        ...(s.escalation?.approvers ?? []).map((a, j) => [`stages.${i}.escalation.approvers.${j}`, a] as const)];
      for (const [path, r] of rules) {
        if (r.type === 'user') {
          const u = await tx.query(`SELECT 1 FROM app.app_user WHERE tenant_id = $1 AND id = $2 AND active AND NOT is_system`, [tenantId, r.userId]);
          if (!u.rowCount) issues.push({ path, message: `stage '${s.name}': the approver is not an active user` });
        } else if (r.type === 'group') {
          const g = await tx.query<{ active: boolean; members: number }>(
            `SELECT g.active, (SELECT count(*)::int FROM app.app_group_member m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id) AS members
               FROM app.app_group g WHERE g.tenant_id = $1 AND g.id = $2`,
            [tenantId, r.groupId],
          );
          const row = g.rows[0];
          if (!row || !row.active) issues.push({ path, message: `stage '${s.name}': the approver group does not exist or is inactive` });
          else if (row.members === 0) issues.push({ path, message: `stage '${s.name}': the approver group has no members` });
        } else if (r.type === 'role') {
          const holders = await this.resolveApprovers(tx, tenantId, [r], '00000000-0000-0000-0000-000000000000', null, {});
          if (holders.length === 0) issues.push({ path, message: `stage '${s.name}': nobody holds the role ${r.role}` });
        }
      }
    }
    return issues;
  }

  /**
   * Test run: which stages a request with this data would go through and who would approve,
   * without writing anything. Uses the same resolution as start().
   */
  async dryRun(spec: ApprovalSpec, requesterId: string, context: Record<string, unknown>): Promise<DryRunResult> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const requester = await tx.query<{ manager_id: string | null }>(`SELECT manager_id FROM app.app_user WHERE tenant_id = $1 AND id = $2`, [tenantId, requesterId]);
    const managerId = requester.rows[0]?.manager_id ?? null;
    const evalContext = { ...context, requester: { id: requesterId, ...(context.requester as object | undefined) } };
    const stages: DryRunResult['stages'] = [];
    for (const s of spec.stages) {
      let applies = true;
      let conditionError: string | undefined;
      if (s.condition) {
        try {
          applies = compileCached(s.condition).test(evalContext);
        } catch (e) {
          applies = false;
          conditionError = (e as Error).message;
        }
      }
      const routed = routeFor(s, evalContext);
      const approvers = applies ? await this.resolveApprovers(tx, tenantId, routed.approvers, requesterId, managerId, evalContext) : [];
      stages.push({
        key: s.key,
        name: s.name,
        ...(s.nameAr ? { nameAr: s.nameAr } : {}),
        applies,
        approvers,
        slaMinutes: s.slaMinutes ?? null,
        ...(conditionError ? { conditionError } : {}),
        ...(s.routes?.length && applies ? { route: routed.route } : {}),
      });
    }
    const applied = stages.filter((s) => s.applies);
    const problems: string[] = [];
    if (applied.length === 0) problems.push('No stage applies to this request');
    for (const s of applied) if (s.approvers.length === 0) problems.push(`Stage '${s.name}' has no eligible approver for this requester`);
    return { stages, problems };
  }

  /** Stage keys of a definition version (the catalog checks form access rules against them). */
  async stageKeys(versionId: string): Promise<string[] | null> {
    const v = await this.getDefinitionVersion(versionId);
    return v ? v.spec.stages.map((s) => s.key) : null;
  }

  // ---------------------------------------------------------------- execution

  /** Status of a definition version (draft, published, retired), or null when it does not exist. For catalog checks. */
  async definitionVersionStatus(versionId: string): Promise<string | null> {
    const { rows } = await currentTx().query<{ status: string }>(
      `SELECT status FROM app.approval_definition_version WHERE tenant_id = $1 AND id = $2`,
      [this.ctx().tenantId, versionId],
    );
    return rows[0]?.status ?? null;
  }

  async start(input: StartApprovalInput): Promise<{ instanceId: string; stepId: string }> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const def = await tx.query<{ spec: unknown; status: string }>(
      `SELECT spec, status FROM app.approval_definition_version WHERE tenant_id = $1 AND id = $2`,
      [tenantId, input.definitionVersionId],
    );
    const row = def.rows[0];
    if (!row) throw notFound('Approval definition version');
    if (row.status !== 'published') throw invalid('approval_definition_not_published', 'Only published definitions can start approvals');
    const check = validateSpec(row.spec);
    if (!check.spec) throw invalid('approval_spec_invalid', 'Stored approval definition is not valid', check.issues);

    const requester = await tx.query<{ manager_id: string | null }>(
      `SELECT manager_id FROM app.app_user WHERE tenant_id = $1 AND id = $2 AND active`,
      [tenantId, input.requesterId],
    );
    if (!requester.rows[0]) throw invalid('requester_inactive', 'Requester is not an active user');

    const evalContext = { ...input.context, requester: { id: input.requesterId, ...(input.context.requester as object | undefined) } };
    const stages: SnapshotStage[] = [];
    const skipped: string[] = [];
    // Stages with no time of their own take the deadline set for the request's priority (if any).
    let byPriority: SlaPolicyRow | null | undefined;
    for (const s of check.spec.stages) {
      if (s.condition && !compileCached(s.condition).test(evalContext)) {
        skipped.push(s.key);
        continue;
      }
      const resolve = (rules: ApproverRule[]) =>
        this.resolveApprovers(tx, tenantId, rules, input.requesterId, requester.rows[0]!.manager_id, evalContext);
      const approvers = await resolve(routeFor(s, evalContext).approvers);
      // A named deadline gives the stage its time, warning and (unless the stage has its own) escalation.
      const policy = s.slaPolicyId
        ? await this.slaPolicy(tx, tenantId, s.slaPolicyId)
        : s.slaMinutes == null
          ? (byPriority ??= await this.priorityPolicy(tx, tenantId, input.taskId))
          : null;
      const escalation = s.escalation?.approvers ?? policy?.escalation ?? null;
      if (approvers.length === 0) {
        throw invalid('approval_no_approvers', `Stage '${s.key}' has no eligible approvers (the requester cannot approve their own request)`);
      }
      stages.push({
        index: stages.length,
        key: s.key,
        name: s.name,
        ...(s.nameAr ? { nameAr: s.nameAr } : {}),
        rule: s.rule,
        approvers,
        escalationApprovers: escalation ? await resolve(escalation) : [],
        commentRequired: s.commentRequired,
        onReturn: s.onReturn,
        pauseSlaOnReturn: s.pauseSlaOnReturn,
        slaMinutes: policy ? policy.target_minutes : (s.slaMinutes ?? null),
        ...(policy ? { slaWarningPercent: policy.warning_percent, slaPolicyName: policy.name } : {}),
        ...(policy?.remind_every_minutes ? { slaRemindEveryMinutes: policy.remind_every_minutes, slaMaxReminders: policy.max_reminders } : {}),
      });
    }
    if (stages.length === 0) throw invalid('approval_no_stages', 'No stage applies to this request');
    const snapshot: ApprovalSnapshot = { stages, skipped };

    let instanceId: string;
    try {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO app.approval_instance (tenant_id, task_id, definition_version_id, requester_id, context, approval_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [tenantId, input.taskId, input.definitionVersionId, input.requesterId, JSON.stringify(input.context), JSON.stringify(snapshot)],
      );
      instanceId = ins.rows[0]!.id;
    } catch (e) {
      if (isPgError(e, '23505', 'approval_instance_task_uk')) throw conflict('approval_exists', 'This task already has an approval');
      throw e;
    }
    await emitEvent(tx, 'approval.started.v1', 'task', input.taskId, tenantId, {
      task_id: input.taskId,
      instance_id: instanceId,
      definition_version_id: input.definitionVersionId,
      stages: stages.map((s) => s.key),
      skipped,
    });
    const stepId = await this.openStep(tx, tenantId, input.taskId, instanceId, stages[0]!, 1);
    return { instanceId, stepId };
  }

  async decide(input: DecideInput): Promise<{ instanceState: string; nextStepId: string | null }> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    if (!userId) throw forbidden('no_user', 'A user is required to decide');
    const inst = await this.lockInstance(tx, tenantId, input.taskId);
    if (inst.state !== 'running') throw conflict('approval_not_running', `Approval is ${inst.state}`);
    const step = await this.openStepOf(tx, tenantId, inst.id);
    if (!step || step.id !== input.stepId) throw conflict('step_not_open', 'This step is no longer open');
    const stage = inst.approval_snapshot.stages[step.stage_index]!;
    const comment = (input.comment ?? '').trim();

    if (input.decision !== 'comment' && input.decision !== 'reassign') {
      if (stage.commentRequired[input.decision] && comment === '') {
        throw invalid('comment_required', `A comment is required to ${input.decision} at stage '${stage.key}'`);
      }
    }
    if (input.decision === 'comment' && comment === '') throw invalid('comment_required', 'Comment is empty');
    if (input.decision === 'reassign' && !input.reassignTo) throw invalid('reassign_target_required', 'reassignTo is required');

    const onBehalfOf = input.decision === 'comment' ? null : await this.actingFor(tx, tenantId, step.id, userId);
    if (input.decision !== 'comment') {
      const cls = await tx.query<{ sys_class_name: string }>(`SELECT sys_class_name FROM app.task WHERE tenant_id = $1 AND id = $2`, [tenantId, input.taskId]);
      const guard = cls.rows[0] ? this.guards.get(cls.rows[0].sys_class_name) : undefined;
      const problems = guard ? await guard.check({ taskId: input.taskId, stageKey: stage.key, decision: input.decision }) : [];
      if (problems.length) throw invalid('decision_blocked', 'Complete the fields this stage requires first', problems);
    }
    await tx.query(
      `INSERT INTO app.approval_decision (tenant_id, instance_id, step_id, task_id, actor_id, on_behalf_of, decision, comment, reassigned_to)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [tenantId, inst.id, step.id, input.taskId, userId, onBehalfOf, input.decision, comment, input.reassignTo ?? null],
    );
    const approver = onBehalfOf ?? userId;

    switch (input.decision) {
      case 'comment':
        return { instanceState: inst.state, nextStepId: step.id };
      case 'reassign': {
        await tx.query(`UPDATE app.approval_step_approver SET pending = false WHERE tenant_id = $1 AND step_id = $2 AND user_id = $3`, [
          tenantId,
          step.id,
          approver,
        ]);
        await tx.query(
          `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id, source) VALUES ($1, $2, $3, $4, 'reassigned')
           ON CONFLICT (tenant_id, step_id, user_id) DO UPDATE SET pending = true`,
          [tenantId, step.id, input.reassignTo, input.taskId],
        );
        await emitEvent(tx, 'approval.reassigned.v1', 'task', input.taskId, tenantId, {
          task_id: input.taskId,
          step_id: step.id,
          from_user: approver,
          to_user: input.reassignTo,
          approvers: [input.reassignTo],
        });
        return { instanceState: inst.state, nextStepId: step.id };
      }
      case 'approve': {
        await tx.query(`UPDATE app.approval_step_approver SET pending = false WHERE tenant_id = $1 AND step_id = $2 AND user_id = $3`, [
          tenantId,
          step.id,
          approver,
        ]);
        if (step.rule === 'all') {
          const left = await tx.query(`SELECT 1 FROM app.approval_step_approver WHERE tenant_id = $1 AND step_id = $2 AND pending`, [
            tenantId,
            step.id,
          ]);
          if ((left.rowCount ?? 0) > 0) return { instanceState: 'running', nextStepId: step.id };
        }
        await this.closeStep(tx, tenantId, input.taskId, step, 'approved', inst);
        const next = inst.approval_snapshot.stages[step.stage_index + 1];
        if (next) {
          await tx.query(`UPDATE app.approval_instance SET current_stage = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, inst.id, next.index]);
          const nextStepId = await this.openStep(tx, tenantId, input.taskId, inst.id, next, inst.round);
          return { instanceState: 'running', nextStepId };
        }
        await this.complete(tx, tenantId, inst, 'approved');
        return { instanceState: 'approved', nextStepId: null };
      }
      case 'reject':
        await this.closeStep(tx, tenantId, input.taskId, step, 'rejected', inst);
        await this.complete(tx, tenantId, inst, 'rejected');
        return { instanceState: 'rejected', nextStepId: null };
      case 'return':
        await this.closeStep(tx, tenantId, input.taskId, step, 'returned', inst);
        await tx.query(`UPDATE app.approval_instance SET state = 'returned' WHERE tenant_id = $1 AND id = $2`, [tenantId, inst.id]);
        await emitEvent(tx, 'approval.returned.v1', 'task', input.taskId, tenantId, {
          task_id: input.taskId,
          instance_id: inst.id,
          step_id: step.id,
          stage_key: stage.key,
          stage_name: stage.name,
          stage_name_ar: stage.nameAr ?? stage.name,
          requester_id: inst.requester_id,
          pause_sla: stage.pauseSlaOnReturn,
          on_return: stage.onReturn,
        });
        return { instanceState: 'returned', nextStepId: null };
      default:
        throw invalid('unknown_decision', 'Unknown decision');
    }
  }

  /** Requester resubmits after a return: restart from stage 1 or resume at the returning stage. */
  async resubmit(taskId: string, context?: Record<string, unknown>): Promise<{ stepId: string }> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const inst = await this.lockInstance(tx, tenantId, taskId);
    if (inst.state !== 'returned') throw conflict('approval_not_returned', `Approval is ${inst.state}`);
    if (userId && userId !== inst.requester_id) throw forbidden('not_requester', 'Only the requester can resubmit');
    const returning = inst.approval_snapshot.stages[inst.current_stage]!;
    const target = returning.onReturn === 'resume' ? returning : inst.approval_snapshot.stages[0]!;
    const round = inst.round + 1;
    await tx.query(
      `UPDATE app.approval_instance SET state = 'running', round = $3, current_stage = $4,
              context = CASE WHEN $5::jsonb IS NULL THEN context ELSE $5::jsonb END
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, inst.id, round, target.index, context ? JSON.stringify(context) : null],
    );
    await emitEvent(tx, 'approval.resubmitted.v1', 'task', taskId, tenantId, {
      task_id: taskId,
      instance_id: inst.id,
      round,
      resume_stage: target.key,
      pause_sla: returning.pauseSlaOnReturn,
    });
    const stepId = await this.openStep(tx, tenantId, taskId, inst.id, target, round);
    return { stepId };
  }

  async cancel(taskId: string): Promise<void> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const inst = await this.lockInstance(tx, tenantId, taskId);
    if (!['running', 'returned'].includes(inst.state)) throw conflict('approval_finished', `Approval is ${inst.state}`);
    if (userId && userId !== inst.requester_id) throw forbidden('not_requester', 'Only the requester can cancel');
    const step = await this.openStepOf(tx, tenantId, inst.id);
    if (step) await this.closeStep(tx, tenantId, taskId, step, 'cancelled', inst);
    await this.complete(tx, tenantId, inst, 'cancelled');
  }

  /**
   * Adds the stage's escalation approvers to an open step (called on stage SLA breach).
   * Returns false when the step is no longer open or the stage has no escalation.
   */
  async escalateStep(stepId: string): Promise<boolean> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const s = await tx.query<{ task_id: string; instance_id: string; stage_index: number; state: string }>(
      `SELECT task_id, instance_id, stage_index, state FROM app.approval_step WHERE tenant_id = $1 AND id = $2`,
      [tenantId, stepId],
    );
    const step = s.rows[0];
    if (!step || step.state !== 'open') return false;
    const inst = await this.lockInstance(tx, tenantId, step.task_id);
    const stage = inst.approval_snapshot.stages[step.stage_index]!;
    const add = stage.escalationApprovers.filter((u) => u !== inst.requester_id);
    if (add.length === 0) return false;
    for (const u of add) {
      await tx.query(
        `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id, source) VALUES ($1, $2, $3, $4, 'escalation')
         ON CONFLICT (tenant_id, step_id, user_id) DO NOTHING`,
        [tenantId, stepId, u, step.task_id],
      );
    }
    await tx.query(`UPDATE app.approval_step SET escalated_at = now() WHERE tenant_id = $1 AND id = $2 AND escalated_at IS NULL`, [
      tenantId,
      stepId,
    ]);
    await emitEvent(tx, 'approval.escalated.v1', 'task', step.task_id, tenantId, {
      task_id: step.task_id,
      step_id: stepId,
      stage_key: stage.key,
      approvers: add,
    });
    return true;
  }

  // ---------------------------------------------------------------- queries

  /** Pending items for the current user and for anyone who delegated to them now. Keyset paged. */
  async inbox(limit = 50, after?: { openedAt: string; stepId: string }): Promise<InboxItem[]> {
    const tx = currentTx();
    const { tenantId, userId } = this.ctx();
    const { rows } = await tx.query<{
      step_id: string;
      task_id: string;
      number: string | null;
      short_description: string;
      sys_class_name: string;
      stage_key: string;
      stage_name: string | null;
      stage_name_ar: string | null;
      opened_at: Date;
      user_id: string;
      opened_by: string;
      priority: number;
      sla_started_at: Date | null;
      sla_warning_at: Date | null;
      sla_due_at: Date | null;
      unread: boolean;
    }>(
      `WITH me AS (SELECT $2::uuid AS user_id UNION ALL SELECT unnest(app.delegators_of($1, $2, now())))
       SELECT DISTINCT ON (a.opened_at, a.step_id) a.step_id, a.task_id, t.number, t.short_description, t.sys_class_name, t.opened_by, t.priority,
              s.stage_key, a.opened_at, a.user_id,
              coalesce(app.task_seen_at(a.tenant_id, a.task_id) < a.opened_at, true) AS unread,
              d.started_at AS sla_started_at, d.warning_at AS sla_warning_at, d.due_at AS sla_due_at,
              (SELECT st ->> 'name' FROM jsonb_array_elements(i.approval_snapshot -> 'stages') st
                WHERE st ->> 'key' = s.stage_key LIMIT 1) AS stage_name,
              (SELECT st ->> 'nameAr' FROM jsonb_array_elements(i.approval_snapshot -> 'stages') st
                WHERE st ->> 'key' = s.stage_key LIMIT 1) AS stage_name_ar
         FROM app.approval_step_approver a
         JOIN me ON me.user_id = a.user_id
         JOIN app.approval_step s ON s.tenant_id = a.tenant_id AND s.id = a.step_id
         JOIN app.approval_instance i ON i.tenant_id = s.tenant_id AND i.id = s.instance_id
         JOIN app.task t ON t.tenant_id = a.tenant_id AND t.id = a.task_id AND t.deleted_at IS NULL
         LEFT JOIN LATERAL app.step_deadline(a.tenant_id, a.step_id) d ON true
        -- Separation of duties: one's own requests never show as work, even through a delegation.
        WHERE a.tenant_id = $1 AND a.pending AND t.opened_by <> $2
          AND ($4::timestamptz IS NULL OR (a.opened_at, a.step_id) < ($4::timestamptz, $5::uuid))
        ORDER BY a.opened_at DESC, a.step_id DESC, (a.user_id = $2) DESC
        LIMIT $3`,
      [tenantId, userId, Math.min(Math.max(limit, 1), 200), after?.openedAt ?? null, after?.stepId ?? null],
    );
    return rows.map((r) => ({
      stepId: r.step_id,
      taskId: r.task_id,
      number: r.number,
      shortDescription: r.short_description,
      sysClassName: r.sys_class_name,
      stageKey: r.stage_key,
      stageName: r.stage_name ?? r.stage_key,
      stageNameAr: r.stage_name_ar,
      openedAt: r.opened_at.toISOString(),
      onBehalfOf: r.user_id === userId ? null : r.user_id,
      requestedBy: r.opened_by,
      priority: r.priority,
      slaStartedAt: r.sla_started_at?.toISOString() ?? null,
      slaWarningAt: r.sla_warning_at?.toISOString() ?? null,
      slaDueAt: r.sla_due_at?.toISOString() ?? null,
      unread: r.unread,
    }));
  }

  /** The current user's own requests whose approval was sent back to them for changes (task ids, newest first). */
  async returnedToMe(): Promise<string[]> {
    const { tenantId, userId } = this.ctx();
    const { rows } = await currentTx().query<{ task_id: string }>(
      `SELECT i.task_id
         FROM app.approval_instance i
         JOIN app.task t ON t.tenant_id = i.tenant_id AND t.id = i.task_id AND t.deleted_at IS NULL AND t.closed_at IS NULL
        WHERE i.tenant_id = $1 AND i.state = 'returned' AND t.opened_by = $2
        ORDER BY i.updated_at DESC
        LIMIT 200`,
      [tenantId, userId],
    );
    return rows.map((r) => r.task_id);
  }

  /**
   * The current user's approve, reject and return decisions: a count per day for the last 7 days
   * (days in the given IANA time zone), and for this month how many were made by the stage's deadline.
   */
  /** Every approve, reject or return the current user made, newest first, with the request's state now. */
  async myActions(filter: 'all' | 'open' | 'closed', limit: number): Promise<MyAction[]> {
    const { tenantId, userId } = this.ctx();
    const { rows } = await currentTx().query<{
      decision_id: string; decision: MyAction['decision']; comment: string; decided_at: Date; stage: { name?: string; nameAr?: string } | null;
      task_id: string; number: string | null; title: string; requester: string | null; state: string; closed_at: Date | null;
      current: { name?: string; nameAr?: string } | null;
    }>(
      `SELECT d.id AS decision_id, d.decision, d.comment, d.decided_at,
              i.approval_snapshot->'stages'->s.stage_index AS stage,
              t.id AS task_id, t.number, t.short_description AS title, u.display_name AS requester,
              i.state, t.closed_at,
              CASE WHEN i.state = 'running' THEN i.approval_snapshot->'stages'->i.current_stage END AS current
         FROM app.approval_decision d
         JOIN app.approval_step s ON s.tenant_id = d.tenant_id AND s.id = d.step_id
         JOIN app.approval_instance i ON i.tenant_id = d.tenant_id AND i.id = d.instance_id
         JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.task_id
         LEFT JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = i.requester_id
        WHERE d.tenant_id = $1 AND d.actor_id = $2 AND d.decision IN ('approve', 'reject', 'return')
          AND ($3 = 'all' OR ($3 = 'open') = (t.closed_at IS NULL))
        ORDER BY d.decided_at DESC
        LIMIT $4`,
      [tenantId, userId, filter, Math.min(Math.max(limit, 1), 200)],
    );
    const outcomeOf = (state: string): MyAction['outcome'] =>
      state === 'approved' || state === 'rejected' || state === 'returned' || state === 'cancelled' ? state : 'running';
    return rows.map((r) => ({
      decisionId: r.decision_id,
      decision: r.decision,
      comment: r.comment,
      decidedAt: r.decided_at.toISOString(),
      stageName: r.stage?.name ?? '',
      stageNameAr: r.stage?.nameAr ?? null,
      taskId: r.task_id,
      number: r.number,
      title: r.title,
      requester: r.requester ?? '',
      outcome: outcomeOf(r.state),
      currentStageName: r.current?.name ?? null,
      currentStageNameAr: r.current?.nameAr ?? null,
      closedAt: r.closed_at?.toISOString() ?? null,
    }));
  }

  async myDecisions(timeZone: string): Promise<MyDecisions> {
    const { tenantId, userId } = this.ctx();
    const { rows } = await currentTx().query<{ day: string; n: number }>(
      `SELECT to_char(d.decided_at AT TIME ZONE $3, 'YYYY-MM-DD') AS day, count(*)::int AS n
         FROM app.approval_decision d
        WHERE d.tenant_id = $1 AND d.actor_id = $2 AND d.decision IN ('approve', 'reject', 'return')
          AND d.decided_at >= (date_trunc('day', now() AT TIME ZONE $3) - interval '6 days') AT TIME ZONE $3
        GROUP BY 1`,
      [tenantId, userId, timeZone],
    );
    const { rows: m } = await currentTx().query<{ decided: number; with_deadline: number; on_time: number }>(
      `SELECT count(*)::int AS decided,
              count(dl.due_at)::int AS with_deadline,
              count(*) FILTER (WHERE dl.due_at IS NOT NULL AND d.decided_at <= dl.due_at)::int AS on_time
         FROM app.approval_decision d
         LEFT JOIN LATERAL app.step_deadline(d.tenant_id, d.step_id) dl ON true
        WHERE d.tenant_id = $1 AND d.actor_id = $2 AND d.decision IN ('approve', 'reject', 'return')
          AND d.decided_at >= date_trunc('month', now() AT TIME ZONE $3) AT TIME ZONE $3`,
      [tenantId, userId, timeZone],
    );
    const counts = new Map(rows.map((r) => [r.day, r.n]));
    const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - (6 - i));
      const date = d.toISOString().slice(0, 10);
      return { date, count: counts.get(date) ?? 0 };
    });
    const r = m[0]!;
    return { days, month: { decided: r.decided, withDeadline: r.with_deadline, onTime: r.on_time } };
  }

  /** The open step of this task waiting for the current user (directly or as a delegate), or null. */
  async myPendingStep(taskId: string): Promise<{ stepId: string; stageKey: string; onBehalfOf: string | null } | null> {
    const { tenantId, userId } = this.ctx();
    if (!userId) return null;
    const { rows } = await currentTx().query<{ step_id: string; stage_key: string; user_id: string }>(
      `WITH me AS (SELECT $2::uuid AS user_id UNION ALL SELECT unnest(app.delegators_of($1, $2, now())))
       SELECT a.step_id, s.stage_key, a.user_id
         FROM app.approval_step_approver a
         JOIN me ON me.user_id = a.user_id
         JOIN app.approval_step s ON s.tenant_id = a.tenant_id AND s.id = a.step_id AND s.state = 'open'
         JOIN app.task t ON t.tenant_id = a.tenant_id AND t.id = a.task_id
        WHERE a.tenant_id = $1 AND a.task_id = $3 AND a.pending AND t.opened_by <> $2
        ORDER BY (a.user_id = $2) DESC
        LIMIT 1`,
      [tenantId, userId, taskId],
    );
    const r = rows[0];
    return r ? { stepId: r.step_id, stageKey: r.stage_key, onBehalfOf: r.user_id === userId ? null : r.user_id } : null;
  }

  /** Number of distinct steps waiting for the current user (directly or through an active delegation). */
  async inboxCount(): Promise<number> {
    return (await this.inboxCounts()).waiting;
  }

  /** Decisions waiting for the signed-in person, and how many of them they have not opened yet. */
  async inboxCounts(): Promise<{ waiting: number; unread: number }> {
    const { tenantId, userId } = this.ctx();
    const { rows } = await currentTx().query<{ n: number; unread: number }>(
      `WITH me AS (SELECT $2::uuid AS user_id UNION ALL SELECT unnest(app.delegators_of($1, $2, now()))),
            w AS (SELECT DISTINCT ON (a.step_id) a.step_id, a.task_id, a.opened_at, a.tenant_id
                    FROM app.approval_step_approver a
                    JOIN me ON me.user_id = a.user_id
                    JOIN app.task t ON t.tenant_id = a.tenant_id AND t.id = a.task_id AND t.deleted_at IS NULL
                   WHERE a.tenant_id = $1 AND a.pending AND t.opened_by <> $2)
       SELECT count(*)::int AS n,
              count(*) FILTER (WHERE coalesce(app.task_seen_at(w.tenant_id, w.task_id) < w.opened_at, true))::int AS unread
         FROM w`,
      [tenantId, userId],
    );
    return { waiting: rows[0]?.n ?? 0, unread: rows[0]?.unread ?? 0 };
  }

  async forTask(taskId: string): Promise<{
    instance: Pick<InstanceRow, 'id' | 'state' | 'current_stage' | 'round'> & { stages: SnapshotStage[] };
    steps: (StepRow & { approvers: { user_id: string; pending: boolean; source: string }[] })[];
    decisions: { step_id: string; actor_id: string; on_behalf_of: string | null; decision: string; comment: string; decided_at: Date }[];
  } | null> {
    const tx = currentTx();
    const { tenantId } = this.ctx();
    const i = await tx.query<InstanceRow>(`SELECT * FROM app.approval_instance WHERE tenant_id = $1 AND task_id = $2`, [tenantId, taskId]);
    const inst = i.rows[0];
    if (!inst) return null;
    const steps = await tx.query<StepRow>(
      `SELECT id, stage_index, stage_key, round, rule, state FROM app.approval_step WHERE tenant_id = $1 AND instance_id = $2
        ORDER BY round, stage_index, opened_at`,
      [tenantId, inst.id],
    );
    const approvers = await tx.query<{ step_id: string; user_id: string; pending: boolean; source: string }>(
      `SELECT step_id, user_id, pending, source FROM app.approval_step_approver WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId],
    );
    const decisions = await tx.query(
      `SELECT step_id, actor_id, on_behalf_of, decision, comment, decided_at FROM app.approval_decision
        WHERE tenant_id = $1 AND task_id = $2 ORDER BY decided_at, id`,
      [tenantId, taskId],
    );
    return {
      instance: { id: inst.id, state: inst.state, current_stage: inst.current_stage, round: inst.round, stages: inst.approval_snapshot.stages },
      steps: steps.rows.map((s) => ({
        ...s,
        approvers: approvers.rows.filter((a) => a.step_id === s.id).map(({ user_id, pending, source }) => ({ user_id, pending, source })),
      })),
      decisions: decisions.rows,
    };
  }

  // ---------------------------------------------------------------- internals

  private ctx(): { tenantId: string; userId?: string } {
    const c = currentDbContext();
    return { tenantId: c.tenantId, userId: c.userId || undefined };
  }

  private async lockInstance(tx: PoolClient, tenantId: string, taskId: string): Promise<InstanceRow> {
    const { rows } = await tx.query<InstanceRow>(
      `SELECT * FROM app.approval_instance WHERE tenant_id = $1 AND task_id = $2 FOR UPDATE`,
      [tenantId, taskId],
    );
    if (!rows[0]) throw notFound('Approval');
    return rows[0];
  }

  private async openStepOf(tx: PoolClient, tenantId: string, instanceId: string): Promise<StepRow | undefined> {
    const { rows } = await tx.query<StepRow>(
      `SELECT id, stage_index, stage_key, round, rule, state FROM app.approval_step
        WHERE tenant_id = $1 AND instance_id = $2 AND state = 'open'`,
      [tenantId, instanceId],
    );
    return rows[0];
  }

  /** The pending approver the user acts as: themselves, or a delegator with an active delegation. */
  private async actingFor(tx: PoolClient, tenantId: string, stepId: string, userId: string): Promise<string | null> {
    const { rows } = await tx.query<{ user_id: string }>(
      `SELECT a.user_id FROM app.approval_step_approver a
        WHERE a.tenant_id = $1 AND a.step_id = $2 AND a.pending
          AND (a.user_id = $3 OR a.user_id = ANY (app.delegators_of($1, $3, now())))
        ORDER BY (a.user_id = $3) DESC, a.user_id LIMIT 1`,
      [tenantId, stepId, userId],
    );
    const r = rows[0];
    if (!r) throw forbidden('not_an_approver', 'You are not an approver of this step');
    return r.user_id === userId ? null : r.user_id;
  }

  private async openStep(tx: PoolClient, tenantId: string, taskId: string, instanceId: string, stage: SnapshotStage, round: number): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.approval_step (tenant_id, instance_id, task_id, stage_index, stage_key, round, rule)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [tenantId, instanceId, taskId, stage.index, stage.key, round, stage.rule],
    );
    const stepId = rows[0]!.id;
    await tx.query(
      `INSERT INTO app.approval_step_approver (tenant_id, step_id, user_id, task_id)
       SELECT $1, $2, u, $3 FROM unnest($4::uuid[]) AS u`,
      [tenantId, stepId, taskId, stage.approvers],
    );
    await emitEvent(tx, 'approval.step_opened.v1', 'task', taskId, tenantId, {
      task_id: taskId,
      instance_id: instanceId,
      step_id: stepId,
      stage_key: stage.key,
      stage_name: stage.name,
      stage_name_ar: stage.nameAr ?? stage.name,
      stage_index: stage.index,
      round,
      approvers: stage.approvers,
      sla_minutes: stage.slaMinutes,
      sla_warning_percent: stage.slaWarningPercent ?? null,
      sla_remind_every_minutes: stage.slaRemindEveryMinutes ?? null,
      sla_max_reminders: stage.slaMaxReminders ?? 0,
    });
    return stepId;
  }

  private async closeStep(tx: PoolClient, tenantId: string, taskId: string, step: StepRow, outcome: string, inst: InstanceRow): Promise<void> {
    const stage = inst.approval_snapshot.stages[step.stage_index];
    await tx.query(`UPDATE app.approval_step SET state = $3, closed_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, step.id, outcome]);
    await tx.query(`UPDATE app.approval_step_approver SET pending = false WHERE tenant_id = $1 AND step_id = $2 AND pending`, [tenantId, step.id]);
    await emitEvent(tx, 'approval.step_closed.v1', 'task', taskId, tenantId, {
      task_id: taskId,
      step_id: step.id,
      stage_key: step.stage_key,
      outcome,
      // Lets the SLA engine ignore stages that never had a timer.
      has_sla: typeof stage?.slaMinutes === 'number',
    });
  }

  private async complete(tx: PoolClient, tenantId: string, inst: InstanceRow, outcome: 'approved' | 'rejected' | 'cancelled'): Promise<void> {
    await tx.query(`UPDATE app.approval_instance SET state = $3, completed_at = now() WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      inst.id,
      outcome,
    ]);
    await emitEvent(tx, 'approval.completed.v1', 'task', inst.task_id, tenantId, {
      task_id: inst.task_id,
      instance_id: inst.id,
      outcome,
    });
  }

  /** Resolves approver rules to active user ids, excluding the requester (separation of duties). */
  // ---------------------------------------------------------------- named deadlines (SLA policies)

  async listSlaPolicies(): Promise<SlaPolicyView[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<SlaPolicyRow & { used_by: { code: string; name: string }[] }>(
      `SELECT p.id, p.name, p.name_ar, p.target_minutes, p.warning_percent, p.escalation, p.remind_every_minutes, p.max_reminders,
              p.active, p.version,
              coalesce((SELECT jsonb_agg(DISTINCT jsonb_build_object('code', d.code, 'name', d.name))
                          FROM app.approval_definition_version v
                          JOIN app.approval_definition d ON d.tenant_id = v.tenant_id AND d.id = v.definition_id
                         WHERE v.tenant_id = p.tenant_id AND v.status = 'published'
                           AND v.spec -> 'stages' @> jsonb_build_array(jsonb_build_object('slaPolicyId', p.id::text))), '[]'::jsonb) AS used_by
         FROM app.sla_policy p WHERE p.tenant_id = $1 ORDER BY p.target_minutes, p.name`,
      [tenantId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      nameAr: r.name_ar,
      targetMinutes: r.target_minutes,
      warningPercent: r.warning_percent,
      escalation: r.escalation,
      remindEveryMinutes: r.remind_every_minutes,
      maxReminders: r.max_reminders,
      active: r.active,
      usedBy: r.used_by,
      version: r.version,
    }));
  }

  async createSlaPolicy(input: SlaPolicyInput): Promise<SlaPolicyView> {
    const tx = currentTx();
    const { tenantId, userId } = currentDbContext();
    try {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO app.sla_policy (tenant_id, name, name_ar, target_minutes, warning_percent, escalation, active, created_by, remind_every_minutes, max_reminders)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          tenantId,
          input.name,
          input.nameAr ?? null,
          input.targetMinutes,
          input.warningPercent,
          input.escalation ? JSON.stringify(input.escalation) : null,
          input.active,
          userId,
          input.remindEveryMinutes,
          input.maxReminders,
        ],
      );
      return (await this.listSlaPolicies()).find((p) => p.id === rows[0]!.id)!;
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('sla_policy_name_taken', 'A deadline with this name already exists');
      throw e;
    }
  }

  async updateSlaPolicy(id: string, input: SlaPolicyInput): Promise<SlaPolicyView> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    try {
      const r = await tx.query(
        `UPDATE app.sla_policy SET name = $3, name_ar = $4, target_minutes = $5, warning_percent = $6, escalation = $7, active = $8,
                remind_every_minutes = $9, max_reminders = $10, version = version + 1, updated_at = now()
          WHERE tenant_id = $1 AND id = $2`,
        [
          tenantId,
          id,
          input.name,
          input.nameAr ?? null,
          input.targetMinutes,
          input.warningPercent,
          input.escalation ? JSON.stringify(input.escalation) : null,
          input.active,
          input.remindEveryMinutes,
          input.maxReminders,
        ],
      );
      if (!r.rowCount) throw notFound('Deadline');
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('sla_policy_name_taken', 'A deadline with this name already exists');
      throw e;
    }
    return (await this.listSlaPolicies()).find((p) => p.id === id)!;
  }

  /** The named deadline each priority takes (priorities without one are left out). */
  async priorityDeadlines(): Promise<{ priority: number; slaPolicyId: string }[]> {
    const { rows } = await currentTx().query<{ priority: number; sla_policy_id: string }>(
      `SELECT priority, sla_policy_id FROM app.priority_deadline WHERE tenant_id = $1 ORDER BY priority`,
      [currentDbContext().tenantId],
    );
    return rows.map((r) => ({ priority: r.priority, slaPolicyId: r.sla_policy_id }));
  }

  /** Sets (or clears, with null) the named deadline of each priority given; others stay as they are. */
  async setPriorityDeadlines(input: PriorityDeadlinesInput): Promise<{ priority: number; slaPolicyId: string }[]> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    for (const x of input) {
      if (x.slaPolicyId === null) {
        await tx.query(`DELETE FROM app.priority_deadline WHERE tenant_id = $1 AND priority = $2`, [tenantId, x.priority]);
        continue;
      }
      const ok = await tx.query(`SELECT 1 FROM app.sla_policy WHERE tenant_id = $1 AND id = $2 AND active`, [tenantId, x.slaPolicyId]);
      if (!ok.rowCount) throw invalid('sla_policy_unknown', 'Pick a deadline from the library that is in use');
      await tx.query(
        `INSERT INTO app.priority_deadline (tenant_id, priority, sla_policy_id) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, priority) DO UPDATE SET sla_policy_id = EXCLUDED.sla_policy_id, updated_at = now()`,
        [tenantId, x.priority, x.slaPolicyId],
      );
    }
    return this.priorityDeadlines();
  }

  /** The named deadline a stage points at; an unknown or switched-off one gives the stage no deadline. */
  private async slaPolicy(tx: PoolClient, tenantId: string, id: string): Promise<SlaPolicyRow | null> {
    const { rows } = await tx.query<SlaPolicyRow>(
      `SELECT id, name, name_ar, target_minutes, warning_percent, escalation, remind_every_minutes, max_reminders, active, version
         FROM app.sla_policy WHERE tenant_id = $1 AND id = $2 AND active`,
      [tenantId, id],
    );
    return rows[0] ?? null;
  }

  /** The named deadline set for a priority, for stages with no time of their own. */
  private async priorityPolicy(tx: PoolClient, tenantId: string, taskId: string): Promise<SlaPolicyRow | null> {
    const { rows } = await tx.query<SlaPolicyRow>(
      `SELECT p.id, p.name, p.name_ar, p.target_minutes, p.warning_percent, p.escalation, p.remind_every_minutes, p.max_reminders, p.active, p.version
         FROM app.task t
         JOIN app.priority_deadline d ON d.tenant_id = t.tenant_id AND d.priority = t.priority
         JOIN app.sla_policy p ON p.tenant_id = d.tenant_id AND p.id = d.sla_policy_id AND p.active
        WHERE t.tenant_id = $1 AND t.id = $2`,
      [tenantId, taskId],
    );
    return rows[0] ?? null;
  }

  private async resolveApprovers(
    tx: PoolClient,
    tenantId: string,
    rules: ApproverRule[],
    requesterId: string,
    managerId: string | null,
    context: Record<string, unknown>,
  ): Promise<string[]> {
    const users = new Set<string>();
    for (const r of rules) {
      let ids: string[] = [];
      switch (r.type) {
        case 'user':
          ids = [r.userId];
          break;
        case 'manager_of_requester':
          ids = managerId ? [managerId] : [];
          break;
        case 'department_head': {
          const h = await tx.query<{ id: string | null }>('SELECT app.department_head_of($1, $2) AS id', [tenantId, requesterId]);
          ids = h.rows[0]?.id ? [h.rows[0].id] : [];
          break;
        }
        case 'field_user': {
          const v = context[r.field];
          ids = typeof v === 'string' ? [v] : [];
          break;
        }
        case 'group':
          ids = (
            await tx.query<{ user_id: string }>(
              `SELECT m.user_id FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
                WHERE m.tenant_id = $1 AND m.group_id = $2 AND g.active`,
              [tenantId, r.groupId],
            )
          ).rows.map((x) => x.user_id);
          break;
        case 'role':
          ids = (
            await tx.query<{ user_id: string }>(
              `SELECT g.user_id FROM app.app_role_grant g WHERE g.tenant_id = $1 AND g.role = $2 AND g.user_id IS NOT NULL
               UNION
               SELECT m.user_id FROM app.app_role_grant g
                 JOIN app.app_group_member m ON m.tenant_id = g.tenant_id AND m.group_id = g.group_id
                WHERE g.tenant_id = $1 AND g.role = $2`,
              [tenantId, r.role],
            )
          ).rows.map((x) => x.user_id);
          break;
        default:
          break;
      }
      ids.forEach((id) => users.add(id));
    }
    users.delete(requesterId);
    if (users.size === 0) return [];
    const active = await tx.query<{ id: string }>(
      `SELECT id FROM app.app_user WHERE tenant_id = $1 AND id = ANY ($2::uuid[]) AND active AND NOT is_system ORDER BY id`,
      [tenantId, [...users].filter((u) => /^[0-9a-f-]{36}$/i.test(u))],
    );
    return active.rows.map((r) => r.id);
  }
}
