import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ApprovalService } from '../approval/public-api';
import { CatalogService, type PublishedService } from '../catalog/public-api';
import { type FormSchema, type PrefillValues, RendererService } from '../renderer/public-api';
import { viewForm, type Viewer } from '../shared/form-runtime/form-access';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { type RequestData, type TaskTypeHandler, TaskTypeRegistry } from './task-type-registry';

export const createRequestInput = z
  .object({
    formData: z.record(z.string(), z.unknown()).default({}),
    companyId: z.uuid().optional(),
    shortDescription: z.string().trim().min(1).max(160).optional(),
    /** false saves a draft (no number, no workflow); true submits. */
    submit: z.boolean().default(true),
  })
  .strict();

export interface TaskView {
  id: string;
  number: string | null;
  sysClassName: string;
  companyId: string;
  state: string;
  priority: number;
  shortDescription: string;
  openedBy: string;
  assignedTo: string | null;
  assignmentGroupId: string | null;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  version: number;
  /** Work for me (Self portal): not opened by me since it reached me. Only on that list. */
  unread?: boolean;
}

export interface TaskService {
  code: string;
  name: string;
  versionNo: number;
  /** published, or retired when a newer version replaced it (a draft on a retired version cannot be submitted). */
  status: string;
}

export interface TaskDetail extends TaskView {
  request: RequestData | null;
  /** The catalog service and the frozen form the request was made with; null for tasks not created from the catalog. */
  service: TaskService | null;
  form: FormSchema | null;
  extension: Record<string, unknown>;
}

export interface Page<T> {
  items: T[];
  /** Pass back as `after` for the next page; null on the last page. */
  nextCursor: string | null;
}

export type MyRequestsFilter = 'draft' | 'open' | 'completed' | 'archived';

/** Closed requests stay in "Completed" for this many days, then move to "Archived". */
export const COMPLETED_WINDOW_DAYS = 90;

export interface TaskCounters {
  draft: number;
  open: number;
  completed: number;
  archived: number;
  /** Assigned to me, or to one of my groups and not yet picked up. */
  todo: number;
}

const TASK_COLUMNS = `t.id, t.number, t.sys_class_name, t.company_id, t.state, t.priority, t.short_description, t.opened_by,
  t.assigned_to, t.assignment_group_id, t.parent_id, t.created_at, t.updated_at, t.closed_at, t.version,
  -- Exact (microsecond) value for keyset cursors; a JS Date would round to milliseconds.
  t.created_at::text AS cursor_at`;

/**
 * BaseTaskService: what every task type shares. Creates requests from the
 * catalog (validated by the Renderer against the service's frozen form
 * version), hands type-specific data to the registered type handler, starts
 * the approval flow, and resolves parents and children. It never contains
 * type-specific logic; types plug in through TaskTypeRegistry.
 */
@Injectable()
export class BaseTaskService {
  constructor(
    private readonly types: TaskTypeRegistry,
    private readonly catalog: CatalogService,
    private readonly renderer: RendererService,
    private readonly approvals: ApprovalService,
  ) {}

  async createRequest(serviceCode: string, input: unknown): Promise<TaskDetail> {
    const a = parse(createRequestInput, input);
    const tx = currentTx();
    const { tenantId, userId, companyIds } = userCtx();
    const svc = await this.catalog.getPublished(serviceCode);
    const handler = this.handlerFor(svc.sysClassName);
    const data = this.validateForm(svc, a.formData, a.submit ? 'submit' : 'draft', await this.catalog.prefillFor(userId));
    const companyId = a.companyId ?? (companyIds.length === 1 ? companyIds[0] : undefined);
    if (!companyId) throw invalid('company_required', 'Choose the company this request is for');
    if (!companyIds.includes(companyId)) throw forbidden('company_not_allowed', 'You cannot raise requests for this company');

    const taskId = await guard(async () => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, priority, short_description, number_prefix, service_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [tenantId, companyId, svc.sysClassName, userId, a.submit ? 'open' : 'draft', svc.defaultPriority, a.shortDescription ?? svc.name.slice(0, 160), svc.numberPrefix, svc.serviceId],
      );
      return rows[0]!.id;
    });
    const request: RequestData = { serviceVersionId: svc.serviceVersionId, formVersionId: svc.formVersionId, formData: data };
    await handler.saveRequest(tx, { tenantId, taskId }, request, true);
    if (a.submit) {
      await this.checkSubmit(handler, { tenantId, taskId }, request, svc.form);
      await this.startWorkflow(svc, taskId, userId, data, handler);
    }
    return this.get(taskId);
  }

  /** Replaces the form data of the caller's own draft. Drafts may be incomplete but never invalid. */
  async updateDraft(taskId: string, formData: unknown, shortDescription?: string): Promise<TaskDetail> {
    const { task, handler, request } = await this.lockOwnDraft(taskId);
    if (shortDescription) {
      await currentTx().query(`UPDATE app.task SET short_description = $3 WHERE tenant_id = $1 AND id = $2`, [task.tenant_id, taskId, shortDescription]);
    }
    const svc = await this.catalog.getVersion(request.serviceVersionId);
    const data = this.validateForm(svc, formData, 'draft', await this.catalog.prefillFor(task.opened_by));
    await handler.saveRequest(currentTx(), { tenantId: task.tenant_id, taskId }, { ...request, formData: data }, false);
    return this.get(taskId);
  }

  /** Submits the caller's draft: full validation, number assigned (by the database), workflow started. */
  async submitDraft(taskId: string, formData?: unknown): Promise<TaskDetail> {
    const tx = currentTx();
    const { task, handler, request } = await this.lockOwnDraft(taskId);
    const svc = await this.catalog.getVersion(request.serviceVersionId);
    // A draft is not running yet: if its service version was replaced, the user restarts on the new one.
    if (svc.status !== 'published') throw conflict('service_version_retired', 'This service has changed since the draft was saved; start a new request');
    const data = this.validateForm(svc, formData ?? request.formData, 'submit', await this.catalog.prefillFor(task.opened_by));
    await handler.saveRequest(tx, { tenantId: task.tenant_id, taskId }, { ...request, formData: data }, false);
    await this.checkSubmit(handler, { tenantId: task.tenant_id, taskId }, { ...request, formData: data }, svc.form);
    await tx.query(`UPDATE app.task SET state = 'open' WHERE tenant_id = $1 AND id = $2`, [task.tenant_id, taskId]);
    await this.startWorkflow(svc, taskId, task.opened_by, data, handler);
    return this.get(taskId);
  }

  /** Requester cancels an open request; a running approval is cancelled with it. */
  async cancel(taskId: string): Promise<TaskDetail> {
    const tx = currentTx();
    const { tenantId, userId } = userCtx();
    const { rows } = await tx.query<{ opened_by: string; state: string }>(
      `SELECT opened_by, state FROM app.task WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [tenantId, taskId],
    );
    const t = rows[0];
    if (!t) throw notFound('Task');
    if (t.opened_by !== userId) throw forbidden('not_requester', 'Only the requester can cancel this request');
    if (['closed', 'cancelled'].includes(t.state)) throw conflict('task_finished', `The request is already ${t.state}`);
    const approval = await this.approvals.forTask(taskId);
    if (approval && ['running', 'returned'].includes(approval.instance.state)) await this.approvals.cancel(taskId);
    await tx.query(`UPDATE app.task SET state = 'cancelled' WHERE tenant_id = $1 AND id = $2`, [tenantId, taskId]);
    return this.get(taskId);
  }

  async get(taskId: string, locale = 'en'): Promise<TaskDetail> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<TaskRow>(`SELECT ${TASK_COLUMNS} FROM app.task t WHERE t.tenant_id = $1 AND t.id = $2 AND t.deleted_at IS NULL`, [tenantId, taskId]);
    if (!rows[0]) throw notFound('Task');
    const view = toView(rows[0]);
    const handler = this.types.get(view.sysClassName);
    const key = { tenantId, taskId };
    const request = handler ? await handler.loadRequest(tx, key) : null;
    const svc = request ? await this.catalog.getVersion(request.serviceVersionId, locale) : null;
    return {
      ...view,
      request: request && svc ? { ...request, formData: await this.redact(taskId, view, svc.form, request.formData) } : request,
      service: svc ? { code: svc.code, name: svc.name, versionNo: svc.versionNo, status: svc.status } : null,
      form: svc ? svc.form : null,
      extension: handler ? await handler.detail(tx, key) : {},
    };
  }

  /** Direct children the caller can see, oldest first. */
  async children(taskId: string, limit = 50, after?: string): Promise<Page<TaskView>> {
    await this.assertVisible(taskId);
    const cur = decodeCursor(after);
    const n = clampLimit(limit);
    const { rows } = await currentTx().query<TaskRow>(
      `SELECT ${TASK_COLUMNS} FROM app.task t
        WHERE t.tenant_id = (SELECT app.ctx_tenant()) AND t.parent_id = $1 AND t.deleted_at IS NULL
          AND ($2::timestamptz IS NULL OR (t.created_at, t.id) > ($2::timestamptz, $3::uuid))
        ORDER BY t.created_at, t.id LIMIT $4`,
      [taskId, cur?.at ?? null, cur?.id ?? null, n + 1],
    );
    return page(rows, n);
  }

  /** Path from the root down to the task's parent, limited to what the caller can see. */
  async ancestors(taskId: string): Promise<TaskView[]> {
    await this.assertVisible(taskId);
    const { rows } = await currentTx().query<TaskRow>(
      `WITH RECURSIVE up AS (
         SELECT t.parent_id, 1 AS depth FROM app.task t WHERE t.tenant_id = (SELECT app.ctx_tenant()) AND t.id = $1
         UNION ALL
         SELECT p.parent_id, up.depth + 1 FROM up JOIN app.task p ON p.tenant_id = (SELECT app.ctx_tenant()) AND p.id = up.parent_id
          WHERE up.depth < 10)
       SELECT ${TASK_COLUMNS}, up.depth FROM up JOIN app.task t ON t.tenant_id = (SELECT app.ctx_tenant()) AND t.id = up.parent_id
        ORDER BY up.depth DESC`,
      [taskId],
    );
    return rows.map(toView);
  }

  /** "My requests" lists: drafts, open requests, completed requests. Newest first, keyset paging. */
  async myRequests(filter: MyRequestsFilter, limit = 50, after?: string): Promise<Page<TaskView>> {
    const { tenantId, userId } = userCtx();
    const cur = decodeCursor(after);
    const n = clampLimit(limit);
    const stateCond = {
      draft: `t.state = 'draft'`,
      open: `t.state <> 'draft' AND t.closed_at IS NULL`,
      completed: `t.closed_at >= now() - make_interval(days => ${COMPLETED_WINDOW_DAYS})`,
      archived: `t.closed_at < now() - make_interval(days => ${COMPLETED_WINDOW_DAYS})`,
    }[filter];
    const { rows } = await currentTx().query<TaskRow>(
      `SELECT ${TASK_COLUMNS} FROM app.task t
        WHERE t.tenant_id = $1 AND t.opened_by = $2 AND t.deleted_at IS NULL AND t.parent_id IS NULL AND ${stateCond}
          AND ($3::timestamptz IS NULL OR (t.created_at, t.id) < ($3::timestamptz, $4::uuid))
        ORDER BY t.created_at DESC, t.id DESC LIMIT $5`,
      [tenantId, userId, cur?.at ?? null, cur?.id ?? null, n + 1],
    );
    return page(rows, n);
  }

  /**
   * To-Do: open work assigned to me, or to one of my groups with nobody picked
   * yet. Approvals are not here; they are in the approval inbox.
   */
  async todo(limit = 50, after?: string): Promise<Page<TaskView>> {
    const { tenantId, userId, groupIds } = userCtx();
    const cur = decodeCursor(after);
    const n = clampLimit(limit);
    const { rows } = await currentTx().query<TaskRow>(
      `SELECT ${TASK_COLUMNS}, coalesce(app.task_seen_at(t.tenant_id, t.id) < t.created_at, true) AS unread FROM app.task t
        WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL AND t.state <> 'draft'
          AND (t.assigned_to = $2 OR (t.assigned_to IS NULL AND t.assignment_group_id = ANY ($3::uuid[])))
          AND ($4::timestamptz IS NULL OR (t.created_at, t.id) < ($4::timestamptz, $5::uuid))
        ORDER BY t.created_at DESC, t.id DESC LIMIT $6`,
      [tenantId, userId, groupIds, cur?.at ?? null, cur?.id ?? null, n + 1],
    );
    return page(rows, n);
  }

  /** Badge counts for the portal menu, in one round trip. The approval inbox count comes from ApprovalService. */
  async counters(): Promise<TaskCounters & { inbox: number; unread: number }> {
    const { tenantId, userId, groupIds } = userCtx();
    const { rows } = await currentTx().query<{ draft: number; open: number; completed: number; archived: number; todo: number; todo_unread: number }>(
      `SELECT
         (SELECT count(*)::int FROM app.task t WHERE t.tenant_id = $1 AND t.opened_by = $2 AND t.deleted_at IS NULL AND t.parent_id IS NULL AND t.state = 'draft') AS draft,
         (SELECT count(*)::int FROM app.task t WHERE t.tenant_id = $1 AND t.opened_by = $2 AND t.deleted_at IS NULL AND t.parent_id IS NULL
             AND t.state <> 'draft' AND t.closed_at IS NULL) AS open,
         (SELECT count(*)::int FROM app.task t WHERE t.tenant_id = $1 AND t.opened_by = $2 AND t.deleted_at IS NULL AND t.parent_id IS NULL
             AND t.closed_at >= now() - make_interval(days => ${COMPLETED_WINDOW_DAYS})) AS completed,
         (SELECT count(*)::int FROM app.task t WHERE t.tenant_id = $1 AND t.opened_by = $2 AND t.deleted_at IS NULL AND t.parent_id IS NULL
             AND t.closed_at < now() - make_interval(days => ${COMPLETED_WINDOW_DAYS})) AS archived,
         (SELECT count(*)::int FROM app.task t WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL AND t.state <> 'draft'
             AND (t.assigned_to = $2 OR (t.assigned_to IS NULL AND t.assignment_group_id = ANY ($3::uuid[])))) AS todo,
         (SELECT count(*)::int FROM app.task t WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL AND t.state <> 'draft'
             AND (t.assigned_to = $2 OR (t.assigned_to IS NULL AND t.assignment_group_id = ANY ($3::uuid[])))
             AND coalesce(app.task_seen_at(t.tenant_id, t.id) < t.created_at, true)) AS todo_unread`,
      [tenantId, userId, groupIds],
    );
    const { todo_unread, ...counts } = rows[0]!;
    const inbox = await this.approvals.inboxCounts();
    // Unread: work waiting for me that I have not opened since it reached me (Self portal's number).
    return { ...counts, inbox: inbox.waiting, unread: inbox.unread + todo_unread };
  }

  /** The signed-in person's own marks on an item: follow up (flag) and favourite (star). */
  async marks(taskId: string): Promise<{ follow: boolean; star: boolean }> {
    const { tenantId, userId } = userCtx();
    const { rows } = await currentTx().query<{ kind: string }>(`SELECT kind FROM app.task_mark WHERE tenant_id = $1 AND user_id = $2 AND task_id = $3`, [
      tenantId,
      userId,
      taskId,
    ]);
    return { follow: rows.some((r) => r.kind === 'follow'), star: rows.some((r) => r.kind === 'star') };
  }

  /** Sets or clears one of the person's own marks on an item. */
  async setMark(taskId: string, kind: string, on: boolean): Promise<{ follow: boolean; star: boolean }> {
    if (kind !== 'follow' && kind !== 'star') throw invalid('mark_kind_invalid', 'A mark is follow or star');
    const { tenantId, userId } = userCtx();
    const tx = currentTx();
    // The item may be read through its module (a memo in CC): the key is checked, not the task's own policies.
    if (on) {
      await tx.query(`INSERT INTO app.task_mark (tenant_id, user_id, task_id, kind) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [tenantId, userId, taskId, kind]);
    } else await tx.query(`DELETE FROM app.task_mark WHERE tenant_id = $1 AND user_id = $2 AND task_id = $3 AND kind = $4`, [tenantId, userId, taskId, kind]);
    return this.marks(taskId);
  }

  /** The signed-in person opened an item: it is no longer unread for them, and its tracking shows when. */
  async markSeen(taskId: string): Promise<void> {
    const { tenantId } = userCtx();
    // Only an item the person may open (a memo's copy holders read the memo through its module).
    await currentTx().query(`SELECT app.task_mark_seen($1, $2)`, [tenantId, taskId]);
  }

  /** Discards the caller's own draft (soft delete; the row stays for audit). */
  async discardDraft(taskId: string): Promise<void> {
    const { task } = await this.lockOwnDraftRow(taskId);
    await currentTx().query(`UPDATE app.task SET deleted_at = now(), deleted_by = $3 WHERE tenant_id = $1 AND id = $2`, [
      task.tenant_id,
      taskId,
      task.opened_by,
    ]);
  }

  /** Class registry with this tenant's configuration and whether a handler is installed. */
  async classes(): Promise<{ sysClassName: string; appCode: string; label: string; numberPrefix: string; active: boolean; handlerInstalled: boolean; config: Record<string, unknown> | null }[]> {
    const { rows } = await currentTx().query(
      `SELECT r.sys_class_name, r.app_code, r.label, r.number_prefix, r.active,
              CASE WHEN c.sys_class_name IS NULL THEN NULL ELSE jsonb_build_object(
                'retentionDays', c.retention_days, 'stateMap', c.state_map,
                'slaEnabled', c.sla_enabled, 'notificationsEnabled', c.notifications_enabled) END AS config
         FROM app.class_registry r
         LEFT JOIN app.class_config c ON c.tenant_id = (SELECT app.ctx_tenant()) AND c.sys_class_name = r.sys_class_name
        ORDER BY r.app_code, r.sys_class_name`,
    );
    return rows.map((r) => ({
      sysClassName: r.sys_class_name,
      appCode: r.app_code,
      label: r.label,
      numberPrefix: r.number_prefix,
      active: r.active,
      handlerInstalled: this.types.get(r.sys_class_name) !== undefined,
      config: r.config,
    }));
  }

  private async startWorkflow(svc: PublishedService, taskId: string, requesterId: string, formData: Record<string, unknown>, handler: TaskTypeHandler): Promise<void> {
    const key = { tenantId: currentDbContext().tenantId, taskId };
    if (handler.beforeWorkflow) await handler.beforeWorkflow(currentTx(), key);
    const chosen = handler.approvalDefinitionFor ? await handler.approvalDefinitionFor(currentTx(), key) : null;
    const definitionVersionId = chosen ?? svc.approvalDefinitionVersionId;
    if (!definitionVersionId) return;
    await this.approvals.start({ taskId, definitionVersionId, requesterId, context: formData });
  }

  private async checkSubmit(handler: TaskTypeHandler, key: { tenantId: string; taskId: string }, request: RequestData, form: FormSchema): Promise<void> {
    if (!handler.validateSubmit) return;
    const errors = await handler.validateSubmit(currentTx(), key, request, form);
    if (errors.length) throw invalid('form_data_invalid', 'Some fields need attention', errors);
  }

  /**
   * Stage- and role-aware view of the answers (form access rules): a viewer gets only the
   * fields they may see. Without access rules the answers are returned as stored.
   */
  private async redact(taskId: string, view: TaskView, form: FormSchema, formData: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!form.access) return formData;
    const c = currentDbContext();
    const pending = await this.approvals.myPendingStep(taskId);
    const viewer: Viewer = pending
      ? { kind: 'approver', stageKey: pending.stageKey, roles: c.roles ?? [] }
      : view.openedBy === c.userId && view.state === 'draft'
        ? { kind: 'requester' }
        : { kind: 'reader', roles: c.roles ?? [] };
    const fields = viewForm(form.fields, form.access, formData, viewer);
    // A field the requester could not see at submit stays readable to them once filled (unless role-restricted).
    return Object.fromEntries(fields.filter((f) => f.visible && f.value !== undefined).map((f) => [f.key, f.value]));
  }

  private validateForm(svc: PublishedService, formData: unknown, mode: 'submit' | 'draft', prefill: PrefillValues): Record<string, unknown> {
    const r = this.renderer.validateSubmission(svc.form, formData, mode, prefill);
    if (!r.ok) throw invalid('form_data_invalid', 'Some fields need attention', r.errors);
    return r.data;
  }

  private handlerFor(sysClassName: string): TaskTypeHandler {
    const h = this.types.get(sysClassName);
    if (!h) throw conflict('task_type_unavailable', `Requests of type ${sysClassName} are not available`);
    return h;
  }

  private async lockOwnDraft(taskId: string) {
    const tx = currentTx();
    const { tenantId } = userCtx();
    const { task } = await this.lockOwnDraftRow(taskId);
    const handler = this.handlerFor(task.sys_class_name);
    const request = await handler.loadRequest(tx, { tenantId, taskId });
    if (!request) throw conflict('task_not_from_catalog', 'This draft was not created from the catalog');
    return { task, handler, request };
  }

  private async lockOwnDraftRow(taskId: string) {
    const tx = currentTx();
    const { tenantId, userId } = userCtx();
    const { rows } = await tx.query<{ tenant_id: string; sys_class_name: string; opened_by: string; state: string }>(
      `SELECT tenant_id, sys_class_name, opened_by, state FROM app.task WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [tenantId, taskId],
    );
    const task = rows[0];
    if (!task) throw notFound('Task');
    if (task.opened_by !== userId) throw forbidden('not_requester', 'Only the author can change a draft');
    if (task.state !== 'draft') throw conflict('task_not_draft', 'The request has already been submitted');
    return { task };
  }

  private async assertVisible(taskId: string): Promise<void> {
    const { rowCount } = await currentTx().query(`SELECT 1 FROM app.task WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1 AND deleted_at IS NULL`, [taskId]);
    if (!rowCount) throw notFound('Task');
  }
}

function userCtx(): { tenantId: string; userId: string; companyIds: readonly string[]; groupIds: readonly string[] } {
  const c = currentDbContext();
  if (!c.userId) throw forbidden('user_required', 'This action needs a signed-in user');
  return { tenantId: c.tenantId, userId: c.userId, companyIds: c.companyIds ?? [], groupIds: c.groupIds ?? [] };
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw invalid('task_input_invalid', 'Request input is not valid', r.error.issues);
  return r.data;
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isPgError(e, '42501')) throw forbidden('task_not_allowed', 'You cannot create this request');
    throw e;
  }
}

export interface TaskRow {
  id: string;
  number: string | null;
  sys_class_name: string;
  company_id: string;
  state: string;
  priority: number;
  short_description: string;
  opened_by: string;
  assigned_to: string | null;
  assignment_group_id: string | null;
  parent_id: string | null;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
  version: number;
  /** created_at as exact text, for keyset cursors. */
  cursor_at: string;
  unread?: boolean;
}

export function toView(r: TaskRow): TaskView {
  return {
    id: r.id,
    number: r.number,
    sysClassName: r.sys_class_name,
    companyId: r.company_id,
    state: r.state,
    priority: r.priority,
    shortDescription: r.short_description,
    openedBy: r.opened_by,
    assignedTo: r.assigned_to,
    assignmentGroupId: r.assignment_group_id,
    parentId: r.parent_id,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    closedAt: r.closed_at ? r.closed_at.toISOString() : null,
    version: r.version,
    ...(r.unread === undefined ? {} : { unread: r.unread }),
  };
}

const clampLimit = (n: number) => (Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 1), 100) : 50);

/** Opaque keyset cursor: base64url of "<exact created_at>|<id>". */
export function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`).toString('base64url');
}

export function decodeCursor(c?: string): { at: string; id: string } | undefined {
  if (!c) return undefined;
  const [at, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  if (!at || !id || at.length > 40 || !/^[0-9a-f-]{36}$/.test(id)) throw invalid('cursor_invalid', 'The page cursor is not valid');
  return { at, id };
}

function page(rows: TaskRow[], n: number): Page<TaskView> {
  const more = rows.length > n;
  const list = more ? rows.slice(0, n) : rows;
  const last = list[list.length - 1];
  return { items: list.map(toView), nextCursor: more && last ? encodeCursor(last.cursor_at, last.id) : null };
}
