import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApprovalService, type DefinitionVersionView, type PriorityDeadlinesInput, type SlaPolicyInput, type SlaPolicyView, validateSpec } from '../approval/public-api';
import { audienceInput, CatalogService, type FormVersionAdmin, serviceKeywords, type ServiceVersionAdmin, serviceVersionInput, TypeSettingsRegistry } from '../catalog/public-api';
import { RendererService } from '../renderer/public-api';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { emitEvent, isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { viewForm } from '../shared/form-runtime/form-access';
import { type JsonChange, jsonDiff } from './json-diff';
import { collectIds, collectRefs, idsToRefs, type RefKind, refsToIds } from './portable-refs';

export type StudioRole = 'admin' | 'designer' | 'publisher' | 'auditor';
export type ItemKind = 'form' | 'approval' | 'service';

const code = z.string().regex(/^[a-z][a-z0-9_.-]{1,99}$/);
const appCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/);

export const changeInput = z.object({ title: z.string().trim().min(1).max(200), description: z.string().max(4000).default('') }).strict();
export const formItemInput = z.object({ code, name: z.string().trim().min(1).max(200), schema: z.unknown() }).strict();
export const approvalItemInput = z
  .object({ code, name: z.string().trim().min(1).max(200), spec: z.unknown(), /** A new shared scenario (Studio admins only). */ shared: z.boolean().optional() })
  .strict();

/** One named approval scenario, its latest versions and the services that link to it. */
export interface ScenarioView {
  code: string;
  name: string;
  appCode: string | null;
  shared: boolean;
  published: { versionId: string; versionNo: number; publishedAt: string | null; stages: { name: string; nameAr?: string; slaMinutes?: number; slaPolicyId?: string }[] } | null;
  /** The draft being changed, and the change request that holds it. */
  draft: { versionId: string; versionNo: number; changeId: string | null } | null;
  usedBy: { appCode: string; code: string; name: string; nameAr: string | null; versionNo: number; latest: boolean }[];
  canEdit: boolean;
}
const servicePayload = z.object({ audience: audienceInput.optional(), active: z.boolean().optional() }).strict();
export const serviceItemInput = serviceVersionInput.extend({ payload: servicePayload.default({}) });
export const grantInput = z
  .object({
    role: z.enum(['admin', 'designer', 'publisher', 'auditor']),
    userId: z.uuid().optional(),
    groupId: z.uuid().optional(),
    appCode: appCodeSchema.optional(),
    serviceCode: code.optional(),
    validFrom: z.iso.datetime({ offset: true }).optional(),
    validUntil: z.iso.datetime({ offset: true }),
    reason: z.string().trim().max(500).default(''),
  })
  .strict()
  .refine((g) => !!g.userId !== !!g.groupId, 'give either userId or groupId')
  .refine((g) => !g.serviceCode || g.appCode, 'a service scope needs an app');
export const testRunInput = z
  .object({ serviceVersionId: z.uuid(), formData: z.record(z.string(), z.unknown()).default({}), requesterId: z.uuid().optional() })
  .strict();

export const PACKAGE_FORMAT = 'unified-portal/studio-package';
const packageSchema = z
  .object({
    format: z.literal(PACKAGE_FORMAT),
    formatVersion: z.literal(1),
    app: appCodeSchema,
    exportedAt: z.string().optional(),
    source: z.object({ environment: z.string().optional(), tenant: z.string().optional() }).optional(),
    forms: z.array(z.object({ code, name: z.string().min(1).max(200), schema: z.unknown() })).max(200).default([]),
    workflows: z.array(z.object({ code, name: z.string().min(1).max(200), spec: z.unknown() })).max(200).default([]),
    services: z
      .array(
        z.object({
          code,
          sysClassName: z.string(),
          name: z.string().min(1).max(200),
          nameAr: z.string().min(1).max(200).nullable().optional(),
          description: z.string().max(4000).default(''),
          descriptionAr: z.string().max(4000).nullable().optional(),
          category: z.string().min(1).max(100),
          categoryAr: z.string().min(1).max(100).nullable().optional(),
          keywords: serviceKeywords.optional(),
          form: code,
          workflow: code.nullable().optional(),
          defaultPriority: z.number().int().min(1).max(5).default(4),
          numberPrefix: z.string().nullable().optional(),
          typeSettings: z.record(z.string(), z.unknown()).default({}),
          audience: z.array(z.unknown()).default([]),
          active: z.boolean().default(true),
        }),
      )
      .max(200)
      .default([]),
  })
  .strict();
export type StudioPackage = z.infer<typeof packageSchema>;

export interface StudioIssue {
  severity: 'error' | 'warning';
  item?: { kind: ItemKind; code: string; versionId: string };
  path: string;
  message: string;
}

export interface ChangeItemView {
  kind: ItemKind;
  versionId: string;
  code: string;
  versionNo: number;
  status: string;
  addedBy: string;
  payload: Record<string, unknown>;
  /** The draft content (form schema, workflow spec, or service fields). */
  content: unknown;
  /** Version currently published for this code, if any. */
  publishedVersionNo: number | null;
  /** Differences from the published version (empty for a new definition). */
  diff: JsonChange[];
}

export interface ChangeRequestView {
  id: string;
  appCode: string;
  title: string;
  description: string;
  status: string;
  origin: string;
  createdBy: string;
  createdAt: string;
  submittedAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** The publisher the author chose to review it (null: any publisher of the app). */
  assignedReviewer: string | null;
  reviewComment: string;
  validation: { ok: boolean; issues: StudioIssue[]; at: string } | null;
  testRun: unknown;
  version: number;
  items: ChangeItemView[];
}

interface ChangeRow {
  id: string;
  app_code: string;
  title: string;
  description: string;
  status: string;
  origin: string;
  created_by: string;
  created_at: Date;
  submitted_at: Date | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  assigned_reviewer: string | null;
  review_comment: string;
  validation: ChangeRequestView['validation'];
  test_run: unknown;
  version: number;
}

interface ItemRow {
  kind: ItemKind;
  version_id: string;
  definition_code: string;
  payload: Record<string, unknown>;
  added_by: string;
}

/**
 * The Development Studio: one editor for every application's forms, workflows
 * (approval matrices) and services. It holds no business logic: definitions are
 * versioned JSON owned by the catalog and approval engines, and the generic
 * Renderer and engines execute them.
 *
 * Governance (brief section 8): design-time roles separate from run-time roles,
 * scoped by app or service and time-limited; work happens in change requests:
 * draft -> automatic validation -> test run -> review with diff -> publish a
 * numbered version (maker-checker: the author never publishes) -> one-step
 * rollback. Published definitions are never deleted. Every action is audited.
 */
@Injectable()
export class StudioService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly approvals: ApprovalService,
    private readonly renderer: RendererService,
    private readonly typeSettings: TypeSettingsRegistry,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'APP_ENVIRONMENT'>,
  ) {}

  // ---------------------------------------------------------------- who and where

  async me(): Promise<{ environment: string; grants: { role: StudioRole; appCode: string | null; serviceCode: string | null; validUntil: string }[] }> {
    const { tenantId, userId } = user();
    const { rows } = await currentTx().query<{ role: StudioRole; app_code: string | null; service_code: string | null; valid_until: Date }>(
      `SELECT role, app_code, service_code, valid_until FROM app.studio_grants($1, $2, now()) ORDER BY role, app_code NULLS FIRST, service_code NULLS FIRST`,
      [tenantId, userId],
    );
    return {
      environment: this.config.APP_ENVIRONMENT,
      grants: rows.map((r) => ({ role: r.role, appCode: r.app_code, serviceCode: r.service_code, validUntil: r.valid_until.toISOString() })),
    };
  }

  // ---------------------------------------------------------------- named deadlines (shared library)

  /** Every Studio user reads the library (stage pickers); only tenant-wide Studio admins change it. */
  async slaPolicies(): Promise<SlaPolicyView[]> {
    if (!(await this.isTenantAdmin())) await this.requireSomeRole();
    return this.approvals.listSlaPolicies();
  }

  async createSlaPolicy(input: SlaPolicyInput): Promise<SlaPolicyView> {
    await this.require('admin', null);
    const p = await this.approvals.createSlaPolicy(input);
    await this.audit('sla_policy_created', { appCode: null, detail: { id: p.id, name: p.name } });
    return p;
  }

  async updateSlaPolicy(id: string, input: SlaPolicyInput): Promise<SlaPolicyView> {
    await this.require('admin', null);
    const p = await this.approvals.updateSlaPolicy(id, input);
    await this.audit('sla_policy_changed', { appCode: null, detail: { id, name: p.name } });
    return p;
  }

  /** Which named deadline each priority takes (stages and items with no time of their own). */
  async priorityDeadlines(): Promise<{ priority: number; slaPolicyId: string }[]> {
    if (!(await this.isTenantAdmin())) await this.requireSomeRole();
    return this.approvals.priorityDeadlines();
  }

  async setPriorityDeadlines(input: PriorityDeadlinesInput): Promise<{ priority: number; slaPolicyId: string }[]> {
    await this.require('admin', null);
    const r = await this.approvals.setPriorityDeadlines(input);
    await this.audit('priority_deadlines_changed', { appCode: null, detail: { set: input } });
    return r;
  }

  /** Registered applications the user may work on, with their task classes and service counts. */
  async apps(): Promise<{ code: string; name: string; nameAr: string | null; description: string; defaultStates: unknown; classes: { sysClassName: string; label: string; numberPrefix: string }[]; services: number; openChanges: number }[]> {
    const { tenantId, userId } = user();
    const { rows } = await currentTx().query(
      `SELECT a.code, a.name, a.name_ar, a.description, a.default_states,
              coalesce((SELECT jsonb_agg(jsonb_build_object('sysClassName', c.sys_class_name, 'label', c.label, 'numberPrefix', c.number_prefix) ORDER BY c.sys_class_name)
                          FROM app.class_registry c WHERE c.app_code = a.code AND c.active), '[]') AS classes,
              (SELECT count(*)::int FROM app.studio_change_request r WHERE r.tenant_id = $1 AND r.app_code = a.code AND r.status IN ('draft', 'in_review', 'rejected')) AS open_changes
         FROM app.app_registry a
        WHERE a.active AND EXISTS (SELECT 1 FROM app.studio_grants($1, $2, now()) g WHERE g.app_code IS NULL OR g.app_code = a.code)
        ORDER BY a.name`,
      [tenantId, userId],
    );
    const out = [];
    for (const r of rows) {
      const classes = r.classes as { sysClassName: string; label: string; numberPrefix: string }[];
      const services = new Set((await this.catalog.listServiceVersions({ sysClassNames: classes.map((c) => c.sysClassName) })).map((s) => s.code)).size;
      out.push({ code: r.code, name: r.name, nameAr: r.name_ar, description: r.description, defaultStates: r.default_states, classes, services, openChanges: r.open_changes });
    }
    return out;
  }

  // ---------------------------------------------------------------- Catalog Manager (reads)

  /** Services of an app: current published version, open draft, history, audience. */
  async services(appCode: string) {
    await this.requireAny(appCode);
    const classes = await this.classesOf(appCode);
    const versions = await this.catalog.listServiceVersions({ sysClassNames: classes });
    const byCode = new Map<string, ServiceVersionAdmin[]>();
    for (const v of versions) byCode.set(v.code, [...(byCode.get(v.code) ?? []), v]);
    const out = [];
    for (const [c, list] of byCode) {
      const published = list.find((v) => v.status === 'published') ?? null;
      out.push({
        code: c,
        sysClassName: list[0]!.sysClassName,
        active: list[0]!.active,
        name: (published ?? list[0]!).name,
        nameAr: (published ?? list[0]!).nameAr,
        category: (published ?? list[0]!).category,
        published: published ? { versionId: published.id, versionNo: published.versionNo, publishedAt: published.publishedAt } : null,
        drafts: list.filter((v) => v.status === 'draft').map((v) => ({ versionId: v.id, versionNo: v.versionNo })),
        versions: list.length,
      });
    }
    return out;
  }

  async serviceDetail(appCode: string, serviceCode: string) {
    await this.requireAny(appCode, serviceCode);
    const versions = await this.catalog.listServiceVersions({ code: serviceCode, sysClassNames: await this.classesOf(appCode) });
    if (!versions.length) throw notFound('Service');
    return {
      code: serviceCode,
      versions,
      audience: await this.catalog.getAudience(serviceCode),
      canRollBack: versions.filter((v) => v.status !== 'draft').length >= 2,
      openChange: await this.openServiceChange(serviceCode),
    };
  }

  /** The open change request that holds this draft version, if any. */
  private async changeOfItem(kind: ItemKind, versionId: string): Promise<string | null> {
    const { rows } = await currentTx().query<{ id: string }>(
      `SELECT r.id FROM app.studio_change_item i JOIN app.studio_change_request r ON r.tenant_id = i.tenant_id AND r.id = i.change_id
        WHERE i.tenant_id = $1 AND i.kind = $2 AND i.version_id = $3 AND r.status IN ('draft', 'in_review', 'rejected') LIMIT 1`,
      [user().tenantId, kind, versionId],
    );
    return rows[0]?.id ?? null;
  }

  /** The change that already holds a draft of this service (draft, in review or rejected), if any: a service has one draft at a time. */
  private async openServiceChange(serviceCode: string, except?: string): Promise<{ id: string; title: string; status: string; versionId: string } | null> {
    const { rows } = await currentTx().query<{ id: string; title: string; status: string; version_id: string }>(
      `SELECT r.id, r.title, r.status, i.version_id
         FROM app.studio_change_item i
         JOIN app.studio_change_request r ON r.tenant_id = i.tenant_id AND r.id = i.change_id
        WHERE i.tenant_id = $1 AND i.kind = 'service' AND i.definition_code = $2
          AND r.status IN ('draft', 'in_review', 'rejected') AND ($3::uuid IS NULL OR r.id <> $3::uuid)
        ORDER BY r.created_at DESC LIMIT 1`,
      [user().tenantId, serviceCode, except ?? null],
    );
    const r = rows[0];
    return r ? { id: r.id, title: r.title, status: r.status, versionId: r.version_id } : null;
  }

  async forms(appCode: string): Promise<FormVersionAdmin[]> {
    await this.requireAny(appCode);
    return [...(await this.catalog.listFormVersions({ appCode })), ...(await this.isTenantAdmin() ? await this.catalog.listFormVersions({ appCode: null }) : [])];
  }

  /** The app's own workflows, plus shared scenarios (any app may use them) and, for Studio admins, the ones made outside the Studio. */
  async workflows(appCode: string): Promise<DefinitionVersionView[]> {
    await this.requireAny(appCode);
    const admin = await this.isTenantAdmin();
    const unowned = (await this.approvals.listDefinitionVersions({ appCode: null })).filter((v) => v.shared || admin);
    return [...(await this.approvals.listDefinitionVersions({ appCode })), ...unowned];
  }

  /**
   * Approval scenarios: every named workflow the user can see (their apps' and the shared
   * ones), with the services whose current published version links to it, and whether
   * that link is the latest published version of the scenario.
   */
  async scenarios(): Promise<ScenarioView[]> {
    const admin = await this.isTenantAdmin();
    const visible = new Map<string, boolean>();
    const canSee = async (app: string | null, shared: boolean) => {
      if (shared || admin) return true;
      if (app === null) return false;
      if (!visible.has(app)) visible.set(app, await this.requireAny(app).then(() => true, () => false));
      return visible.get(app)!;
    };
    const canDesign = new Map<string, boolean>();
    const designer = async (app: string) => {
      if (!canDesign.has(app)) canDesign.set(app, await this.has('designer', app));
      return canDesign.get(app)!;
    };
    const byCode = new Map<string, DefinitionVersionView[]>();
    for (const v of await this.approvals.listDefinitionVersions({})) byCode.set(v.code, [...(byCode.get(v.code) ?? []), v]);

    // Current published version of every service, with its app.
    const appOf = new Map<string, string>();
    const { rows: classes } = await currentTx().query<{ sys_class_name: string; app_code: string }>(`SELECT sys_class_name, app_code FROM app.class_registry`);
    for (const c of classes) appOf.set(c.sys_class_name, c.app_code);
    const current = new Map<string, ServiceVersionAdmin>();
    for (const s of await this.catalog.listServiceVersions({})) if (s.status === 'published' && !current.has(s.code)) current.set(s.code, s);

    const out: ScenarioView[] = [];
    for (const [c, list] of byCode) {
      const head = list[0]!;
      if (!(await canSee(head.appCode, head.shared))) continue;
      const published = list.find((v) => v.status === 'published') ?? null;
      const draft = list.find((v) => v.status === 'draft') ?? null;
      const versionNo = new Map(list.map((v) => [v.id, v.versionNo]));
      const usedBy: ScenarioView['usedBy'] = [];
      for (const s of current.values()) {
        if (!s.approvalDefinitionVersionId || !versionNo.has(s.approvalDefinitionVersionId)) continue;
        const app = appOf.get(s.sysClassName);
        if (!app || !(await canSee(app, false))) continue;
        usedBy.push({ appCode: app, code: s.code, name: s.name, nameAr: s.nameAr, versionNo: versionNo.get(s.approvalDefinitionVersionId)!, latest: s.approvalDefinitionVersionId === published?.id });
      }
      out.push({
        code: c,
        name: (published ?? head).name,
        appCode: head.appCode,
        shared: head.shared,
        published: published && {
          versionId: published.id,
          versionNo: published.versionNo,
          publishedAt: published.publishedAt,
          stages: published.spec.stages.map((s) => ({
            name: s.name,
            ...(s.nameAr ? { nameAr: s.nameAr } : {}),
            ...(s.slaMinutes ? { slaMinutes: s.slaMinutes } : {}),
            ...(s.slaPolicyId ? { slaPolicyId: s.slaPolicyId } : {}),
          })),
        },
        draft: draft && { versionId: draft.id, versionNo: draft.versionNo, changeId: await this.changeOfItem('approval', draft.id) },
        usedBy: usedBy.sort((a, b) => a.name.localeCompare(b.name)),
        canEdit: head.appCode === null ? admin : await designer(head.appCode),
      });
    }
    return out.sort((a, b) => Number(b.shared) - Number(a.shared) || a.name.localeCompare(b.name));
  }

  /**
   * Opens one change request in the app that moves every service of the app still on an
   * older version of the scenario to its latest published version. Services already being
   * changed elsewhere are left out and listed, so nothing changes without review.
   */
  async updateScenarioServices(appCode: string, scenarioCode: string): Promise<{ change: ChangeRequestView; skipped: { code: string; changeId: string }[] }> {
    await this.require('designer', appCode);
    const versions = await this.approvals.listDefinitionVersions({ code: scenarioCode });
    const latest = versions.find((v) => v.status === 'published');
    if (!latest) throw notFound('Published approval scenario');
    const ids = new Set(versions.map((v) => v.id));
    const current = new Map<string, ServiceVersionAdmin>();
    for (const s of await this.catalog.listServiceVersions({ sysClassNames: await this.classesOf(appCode) })) if (s.status === 'published' && !current.has(s.code)) current.set(s.code, s);
    const outdated = [...current.values()].filter((s) => s.approvalDefinitionVersionId && ids.has(s.approvalDefinitionVersionId) && s.approvalDefinitionVersionId !== latest.id);
    if (!outdated.length) throw invalid('scenario_up_to_date', 'Every service of this app already uses the latest version of this scenario');
    const skipped: { code: string; changeId: string }[] = [];
    const ready: ServiceVersionAdmin[] = [];
    for (const s of outdated) {
      const open = await this.openServiceChange(s.code);
      if (open) skipped.push({ code: s.code, changeId: open.id });
      else ready.push(s);
    }
    if (!ready.length) throw conflict('services_being_changed', 'Every service to update is already being changed in another change request; finish those first');
    const change = await this.createChange(appCode, {
      title: `Use the latest ${latest.name} (v${latest.versionNo})`,
      description: `Moves ${ready.map((s) => s.name).join(', ')} to version ${latest.versionNo} of the approval scenario ${latest.name}.`,
    });
    for (const s of ready) {
      await this.addService(change.id, {
        code: s.code, sysClassName: s.sysClassName, name: s.name, ...(s.nameAr ? { nameAr: s.nameAr } : {}),
        description: s.description, ...(s.descriptionAr ? { descriptionAr: s.descriptionAr } : {}),
        category: s.category, ...(s.categoryAr ? { categoryAr: s.categoryAr } : {}), keywords: s.keywords,
        formVersionId: s.formVersionId, approvalDefinitionVersionId: latest.id, defaultPriority: s.defaultPriority,
        ...(s.numberPrefix ? { numberPrefix: s.numberPrefix } : {}), typeSettings: s.typeSettings, payload: {},
      });
    }
    return { change: await this.getChange(change.id), skipped };
  }

  async formVersion(id: string): Promise<FormVersionAdmin> {
    const v = await this.catalog.getFormVersionAdmin(id);
    if (!v) throw notFound('Form version');
    await this.requireAny(v.appCode);
    return v;
  }

  async workflowVersion(id: string): Promise<DefinitionVersionView> {
    const v = await this.approvals.getDefinitionVersion(id);
    if (!v) throw notFound('Workflow version');
    await this.requireAny(v.appCode);
    return v;
  }

  /** Field types and prefill sources the Form Designer offers (from the registries in code). */
  async designerCatalog() {
    const { rows } = await currentTx().query<{ key: string; label: string; label_ar: string | null }>(`SELECT * FROM app.profile_field_sources((SELECT app.ctx_tenant()))`);
    return {
      fieldTypes: this.renderer.types.list(),
      prefillSources: [
        'requester.displayName',
        'requester.email',
        'requester.employeeId',
        'requester.department',
        'requester.branch',
        'requester.jobTitle',
        ...rows.map((r) => `requester.custom.${r.key}`),
      ],
      /** Names of the organisation's own profile fields, for the custom sources above. */
      customPrefill: rows.map((r) => ({ source: `requester.custom.${r.key}`, label: r.label, labelAr: r.label_ar })),
    };
  }

  // ---------------------------------------------------------------- change requests

  async listChanges(appCode: string): Promise<Omit<ChangeRequestView, 'items'>[]> {
    await this.requireAny(appCode);
    const { rows } = await currentTx().query<ChangeRow>(
      `SELECT * FROM app.studio_change_request WHERE tenant_id = $1 AND app_code = $2 ORDER BY created_at DESC LIMIT 200`,
      [user().tenantId, appCode],
    );
    return rows.map(changeView);
  }

  async createChange(appCode: string, input: unknown, origin: 'studio' | 'import' = 'studio'): Promise<ChangeRequestView> {
    await this.require('designer', appCode);
    const a = parse(changeInput, input);
    const { tenantId, userId } = user();
    const { rows } = await currentTx().query<{ id: string }>(
      `INSERT INTO app.studio_change_request (tenant_id, app_code, title, description, origin, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [tenantId, appCode, a.title, a.description, origin, userId],
    );
    await this.audit('change_created', { appCode, changeId: rows[0]!.id, detail: { title: a.title, origin } });
    return this.getChange(rows[0]!.id);
  }

  async getChange(id: string): Promise<ChangeRequestView> {
    const c = await this.changeRow(id);
    await this.requireAny(c.app_code);
    const items: ChangeItemView[] = [];
    for (const i of await this.itemRows(id)) items.push(await this.itemView(i));
    return { ...changeView(c), items };
  }

  async addForm(changeId: string, input: unknown): Promise<ChangeRequestView> {
    const c = await this.editableChange(changeId);
    const a = parse(formItemInput, input);
    await this.assertDefinitionInApp('form', a.code, c.app_code);
    const v = await this.catalog.createFormVersion({ ...a, appCode: c.app_code });
    await this.addItem(c, 'form', v.versionId, a.code);
    return this.getChange(changeId);
  }

  async addWorkflow(changeId: string, input: unknown): Promise<ChangeRequestView> {
    const c = await this.editableChange(changeId);
    const a = parse(approvalItemInput, input);
    if (a.shared) {
      await this.require('admin', null);
      const existing = await this.approvals.listDefinitionVersions({ code: a.code });
      if (existing.length && !existing[0]!.shared) throw conflict('definition_owned_elsewhere', `The code ${a.code} is already used by ${existing[0]!.appCode ?? 'a definition made outside the Studio'}`);
    }
    await this.assertDefinitionInApp('approval', a.code, c.app_code);
    const v = await this.approvals.createDefinitionVersion(a.code, a.name, a.spec, c.app_code, a.shared ?? false);
    await this.addItem(c, 'approval', v.versionId, a.code);
    return this.getChange(changeId);
  }

  async addService(changeId: string, input: unknown): Promise<ChangeRequestView> {
    const c = await this.editableChange(changeId);
    const a = parse(serviceItemInput, input);
    await this.require('designer', c.app_code, a.code);
    if (!(await this.classesOf(c.app_code)).includes(a.sysClassName)) throw invalid('class_not_in_app', `Requests of type ${a.sysClassName} do not belong to this app`);
    // One draft per service: a second one would point at the first one's form and flow, which only that change can publish.
    const open = await this.openServiceChange(a.code);
    if (open) {
      throw conflict(
        'service_draft_open',
        open.id === changeId
          ? `This change already holds the service ${a.code}; edit it there`
          : `The service ${a.code} is already being changed in change CR-${open.id.slice(-6).toUpperCase()} ("${open.title}"); continue there or withdraw that change first`,
      );
    }
    const v = await this.catalog.createServiceVersion(a);
    await this.addItem(c, 'service', v.versionId, a.code, a.payload);
    return this.getChange(changeId);
  }

  async updateItem(changeId: string, kind: ItemKind, versionId: string, input: unknown): Promise<ChangeRequestView> {
    const c = await this.editableChange(changeId);
    const item = (await this.itemRows(changeId)).find((i) => i.kind === kind && i.version_id === versionId);
    if (!item) throw notFound('Change item');
    if (kind === 'form') {
      const a = parse(formItemInput.omit({ code: true }), input);
      await this.catalog.updateFormDraft(versionId, a.schema, a.name);
    } else if (kind === 'approval') {
      const a = parse(approvalItemInput.omit({ code: true }), input);
      await this.approvals.updateDraftVersion(versionId, a.spec, a.name);
    } else {
      await this.require('designer', c.app_code, item.definition_code);
      const a = parse(serviceItemInput.omit({ code: true, sysClassName: true }), input);
      await this.catalog.updateServiceDraft(versionId, a);
      await currentTx().query(`UPDATE app.studio_change_item SET payload = $4 WHERE tenant_id = $1 AND change_id = $2 AND version_id = $3`, [
        user().tenantId,
        changeId,
        versionId,
        JSON.stringify(a.payload),
      ]);
    }
    await this.touched(c, 'item_updated', { kind, code: item.definition_code, versionId });
    return this.getChange(changeId);
  }

  async removeItem(changeId: string, kind: ItemKind, versionId: string): Promise<ChangeRequestView> {
    const c = await this.editableChange(changeId);
    const item = (await this.itemRows(changeId)).find((i) => i.kind === kind && i.version_id === versionId);
    if (!item) throw notFound('Change item');
    await currentTx().query(`DELETE FROM app.studio_change_item WHERE tenant_id = $1 AND change_id = $2 AND kind = $3 AND version_id = $4`, [user().tenantId, changeId, kind, versionId]);
    try {
      if (kind === 'approval') await this.approvals.deleteDraftVersion(versionId);
      else await this.catalog.deleteDraft(kind, versionId);
    } catch (e) {
      if (isPgError(e, '23503')) throw conflict('draft_in_use', 'Another draft in this change still uses it; remove that first');
      throw e;
    }
    await this.touched(c, 'item_removed', { kind, code: item.definition_code, versionId });
    return this.getChange(changeId);
  }

  /** Automatic validation (brief section 8): no dead-end flows, no missing approvers, no deleted fields in use. */
  async validate(changeId: string): Promise<{ ok: boolean; issues: StudioIssue[]; at: string }> {
    const c = await this.changeRow(changeId);
    await this.requireAny(c.app_code);
    const issues = await this.runValidation(c);
    const result = { ok: !issues.some((i) => i.severity === 'error'), issues, at: new Date().toISOString() };
    if (['draft', 'in_review', 'rejected'].includes(c.status)) {
      await currentTx().query(`UPDATE app.studio_change_request SET validation = $3 WHERE tenant_id = $1 AND id = $2`, [user().tenantId, changeId, JSON.stringify(result)]);
    }
    await this.audit('change_validated', { appCode: c.app_code, changeId, detail: { ok: result.ok, issues: issues.length } });
    return result;
  }

  /**
   * Test run with fake data: validates the answers like a real submit, then shows the
   * stages that would apply, who would approve each, what each approver sees and edits,
   * and what happens after approval. Nothing is created.
   */
  async testRun(changeId: string | null, input: unknown) {
    const a = parse(testRunInput, input);
    const svc = await this.catalog.getServiceVersionAdmin(a.serviceVersionId);
    if (!svc) throw notFound('Service version');
    const app = await this.appOfClass(svc.sysClassName);
    await this.requireAny(app, svc.code);
    const requesterId = a.requesterId ?? user().userId;
    const formV = await this.catalog.getFormVersionAdmin(svc.formVersionId);
    const form = formV ? this.renderer.validateSchema(formV.schema).schema : undefined;
    if (!form) throw invalid('form_invalid', 'The form of this service is not valid');
    const submission = this.renderer.validateSubmission(form, a.formData, 'submit', await this.catalog.prefillFor(requesterId));
    const data = submission.ok ? submission.data : a.formData;
    let stages: unknown[] = [];
    let problems: string[] = [];
    if (svc.approvalDefinitionVersionId) {
      const flow = await this.approvals.getDefinitionVersion(svc.approvalDefinitionVersionId);
      if (flow) {
        const run = await this.approvals.dryRun(flow.spec, requesterId, data);
        problems = run.problems;
        stages = await Promise.all(
          run.stages.map(async (s) => {
            const view = viewForm(form.fields, form.access, data, { kind: 'approver', stageKey: s.key, roles: [] });
            return {
              ...s,
              approverNames: await this.userNames(s.approvers).then((n) => s.approvers.map((id) => n[id] ?? id)),
              editable: view.filter((f) => f.editable).map((f) => f.key),
              required: view.filter((f) => f.required).map((f) => f.key),
              hidden: view.filter((f) => !f.visible).map((f) => f.key),
            };
          }),
        );
      }
    }
    const result = {
      at: new Date().toISOString(),
      serviceVersionId: svc.id,
      requesterId,
      formErrors: submission.ok ? [] : submission.errors,
      data,
      stages,
      problems,
      afterApproval: this.typeSettings.describeOutcome(svc.sysClassName, svc.typeSettings, data),
    };
    if (changeId) {
      const c = await this.changeRow(changeId);
      if (['draft', 'in_review', 'rejected'].includes(c.status)) {
        await currentTx().query(`UPDATE app.studio_change_request SET test_run = $3 WHERE tenant_id = $1 AND id = $2`, [user().tenantId, changeId, JSON.stringify(result)]);
      }
      await this.audit('test_run', { appCode: c.app_code, changeId, entityKind: 'service', entityCode: svc.code, detail: { ok: submission.ok && problems.length === 0 } });
    }
    return result;
  }

  /** Who can review a change: the app's publishers (and Studio admins), never its author. */
  async reviewers(changeId: string): Promise<{ id: string; name: string; email: string }[]> {
    const c = await this.changeRow(changeId);
    await this.require('designer', c.app_code);
    return this.publishersOf(c);
  }

  private async publishersOf(c: ChangeRow): Promise<{ id: string; name: string; email: string }[]> {
    const { rows } = await currentTx().query<{ id: string; name: string; email: string }>(
      `SELECT u.id, u.display_name AS name, u.email FROM app.app_user u
        WHERE u.tenant_id = $1 AND u.active AND NOT u.is_system AND u.id <> $2
          AND EXISTS (SELECT 1 FROM app.studio_grants($1, u.id, now()) g
                       WHERE g.role IN ('publisher', 'admin') AND (g.app_code IS NULL OR g.app_code = $3))
        ORDER BY u.display_name`,
      [user().tenantId, c.created_by, c.app_code],
    );
    return rows;
  }

  async submit(changeId: string, input: unknown = {}): Promise<ChangeRequestView> {
    const { reviewerId } = parse(z.object({ reviewerId: z.string().uuid().nullish() }).strict(), input ?? {});
    const c = await this.changeRow(changeId, true);
    await this.require('designer', c.app_code);
    if (c.status !== 'draft') throw conflict('change_not_draft', 'Only a draft can be submitted for review');
    const items = await this.itemRows(changeId);
    if (!items.length) throw invalid('change_empty', 'Add at least one form, workflow or service first');
    const v = await this.validate(changeId);
    if (!v.ok) throw invalid('change_invalid', 'Fix the validation errors before submitting', v.issues);
    // The app's publishers (the author cannot publish their own change); the one chosen, if any.
    const publishers = await this.publishersOf(c);
    if (reviewerId && !publishers.some((p) => p.id === reviewerId)) throw invalid('reviewer_not_publisher', 'The reviewer must be a publisher of this app other than the author');
    await currentTx().query(`UPDATE app.studio_change_request SET status = 'in_review', submitted_at = now(), assigned_reviewer = $3 WHERE tenant_id = $1 AND id = $2`, [
      user().tenantId,
      changeId,
      reviewerId ?? null,
    ]);
    await this.audit('change_submitted', { appCode: c.app_code, changeId, ...(reviewerId ? { detail: { reviewerId } } : {}) });
    await emitEvent(currentTx(), 'studio.change_submitted.v1', 'studio_change', changeId, user().tenantId, {
      change_id: changeId,
      app_code: c.app_code,
      title: c.title,
      author_id: c.created_by,
      recipients: reviewerId ? [reviewerId] : publishers.map((r) => r.id),
    });
    return this.getChange(changeId);
  }

  /** The author takes a change back to draft (from review) or reworks a rejected one, or withdraws it. */
  async reopen(changeId: string): Promise<ChangeRequestView> {
    const c = await this.changeRow(changeId, true);
    await this.require('designer', c.app_code);
    if (c.status !== 'in_review' && c.status !== 'rejected') throw conflict('change_not_reopenable', 'Only a change in review or rejected can go back to draft');
    await this.setStatus(changeId, 'draft');
    await this.audit('change_reopened', { appCode: c.app_code, changeId });
    return this.getChange(changeId);
  }

  async withdraw(changeId: string): Promise<ChangeRequestView> {
    const c = await this.changeRow(changeId, true);
    await this.require('designer', c.app_code);
    if (c.status !== 'draft' && c.status !== 'rejected') throw conflict('change_not_withdrawable', 'Only a draft or rejected change can be withdrawn');
    // Drafts that never shipped are removed; the change request and its audit trail stay.
    for (const i of await this.itemRows(changeId)) {
      await currentTx().query(`DELETE FROM app.studio_change_item WHERE tenant_id = $1 AND change_id = $2 AND kind = $3 AND version_id = $4`, [user().tenantId, changeId, i.kind, i.version_id]);
    }
    for (const kind of ['service', 'approval', 'form'] as const) {
      for (const i of (await this.itemRowsWithDeleted(changeId, kind)) ?? []) {
        if (kind === 'approval') await this.approvals.deleteDraftVersion(i).catch(() => undefined);
        else await this.catalog.deleteDraft(kind, i).catch(() => undefined);
      }
    }
    await this.setStatus(changeId, 'withdrawn');
    await this.audit('change_withdrawn', { appCode: c.app_code, changeId });
    return this.getChange(changeId);
  }

  async reject(changeId: string, comment: string): Promise<ChangeRequestView> {
    const c = await this.changeRow(changeId, true);
    await this.require('publisher', c.app_code);
    if (c.status !== 'in_review') throw conflict('change_not_in_review', 'Only a change in review can be rejected');
    if (!comment.trim()) throw invalid('comment_required', 'Say what needs to change');
    await this.review(changeId, 'rejected', comment);
    await this.audit('change_rejected', { appCode: c.app_code, changeId, detail: { comment } });
    await this.notifyAuthor(c, 'rejected', comment);
    return this.getChange(changeId);
  }

  /**
   * Publishes every draft in the change as a new numbered version, in one transaction:
   * forms, then workflows, then services (a service is published only with its parts).
   * Maker-checker: the publisher is neither the author of the change nor of any draft in it.
   */
  async publish(changeId: string, comment = ''): Promise<ChangeRequestView> {
    const c = await this.changeRow(changeId, true);
    await this.require('publisher', c.app_code);
    if (c.status !== 'in_review') throw conflict('change_not_in_review', 'Only a change in review can be published');
    const { userId } = user();
    if (c.created_by === userId) throw forbidden('maker_checker', 'The author of a change cannot publish it');
    const items = await this.itemRows(changeId);
    if (items.some((i) => i.added_by === userId)) throw forbidden('maker_checker', 'You authored part of this change, so someone else must publish it');
    const issues = await this.runValidation(c);
    if (issues.some((i) => i.severity === 'error')) throw invalid('change_invalid', 'The change no longer validates', issues);
    const order: ItemKind[] = ['form', 'approval', 'service'];
    for (const kind of order) {
      for (const i of items.filter((x) => x.kind === kind)) {
        if (kind === 'form') await this.catalog.publishFormVersion(i.version_id);
        else if (kind === 'approval') await this.approvals.publishDefinitionVersion(i.version_id);
        else {
          await this.catalog.publishServiceVersion(i.version_id);
          const p = servicePayload.parse(i.payload ?? {});
          if (p.audience) await this.catalog.setAudience(i.definition_code, p.audience);
          if (p.active !== undefined) await this.catalog.setActive(i.definition_code, p.active);
        }
      }
    }
    await this.review(changeId, 'published', comment);
    await this.notifyAuthor(c, 'published', comment);
    await this.audit('change_published', { appCode: c.app_code, changeId, detail: { items: items.map((i) => ({ kind: i.kind, code: i.definition_code, versionId: i.version_id })) } });
    return this.getChange(changeId);
  }

  /** Tells the author what became of the change they sent (published, or sent back with a note). */
  private async notifyAuthor(c: { id: string; app_code: string; title: string; created_by: string }, outcome: 'published' | 'rejected', comment: string) {
    await emitEvent(currentTx(), 'studio.change_reviewed.v1', 'studio_change', c.id, user().tenantId, {
      change_id: c.id,
      app_code: c.app_code,
      title: c.title,
      outcome,
      comment,
      reviewer_id: user().userId,
      recipients: [c.created_by],
    });
  }

  /** One-step rollback of a service to the version published before the current one. */
  async rollback(appCode: string, serviceCode: string) {
    await this.require('publisher', appCode, serviceCode);
    await this.assertServiceInApp(serviceCode, appCode);
    const r = await this.catalog.restoreServiceVersion(serviceCode);
    await this.audit('service_rolled_back', { appCode, entityKind: 'service', entityCode: serviceCode, detail: r });
    return r;
  }

  async setServiceActive(appCode: string, serviceCode: string, active: boolean): Promise<void> {
    await this.require('publisher', appCode, serviceCode);
    await this.assertServiceInApp(serviceCode, appCode);
    await this.catalog.setActive(serviceCode, active);
    await this.audit(active ? 'service_activated' : 'service_deactivated', { appCode, entityKind: 'service', entityCode: serviceCode });
  }

  // ---------------------------------------------------------------- export / import (Dev, Test, Prod)

  /** Package of the published services of an app (or some of them) with their forms and workflows, portable between environments. */
  async exportPackage(appCode: string, serviceCodes?: string[]): Promise<StudioPackage> {
    await this.requireAny(appCode);
    const classes = await this.classesOf(appCode);
    const current = (await this.catalog.listServiceVersions({ sysClassNames: classes })).filter((v) => v.status === 'published' && (!serviceCodes?.length || serviceCodes.includes(v.code)));
    const forms = new Map<string, { code: string; name: string; schema: unknown }>();
    const workflows = new Map<string, { code: string; name: string; spec: unknown }>();
    const services = [];
    for (const s of current) {
      const f = await this.catalog.getFormVersionAdmin(s.formVersionId);
      if (f) forms.set(f.code, { code: f.code, name: f.name, schema: f.schema });
      let workflow: string | null = null;
      if (s.approvalDefinitionVersionId) {
        const w = await this.approvals.getDefinitionVersion(s.approvalDefinitionVersionId);
        if (w) {
          workflows.set(w.code, { code: w.code, name: w.name, spec: w.spec });
          workflow = w.code;
        }
      }
      services.push({
        code: s.code,
        sysClassName: s.sysClassName,
        name: s.name,
        nameAr: s.nameAr,
        description: s.description,
        ...(s.descriptionAr ? { descriptionAr: s.descriptionAr } : {}),
        category: s.category,
        ...(s.categoryAr ? { categoryAr: s.categoryAr } : {}),
        ...(s.keywords.en.length || s.keywords.ar.length ? { keywords: s.keywords } : {}),
        form: f?.code ?? '',
        workflow,
        defaultPriority: s.defaultPriority,
        ...(s.numberPrefix ? { numberPrefix: s.numberPrefix } : {}),
        typeSettings: s.typeSettings,
        audience: await this.catalog.getAudience(s.code),
        active: s.active,
      });
    }
    const raw = { forms: [...forms.values()], workflows: [...workflows.values()], services };
    const names = await this.namesFor(collectIds(raw));
    const portable = idsToRefs(raw, (kind, id) => names[kind].get(id)) as Pick<StudioPackage, 'forms' | 'workflows' | 'services'>;
    await this.audit('package_exported', { appCode, detail: { services: services.map((s) => s.code) } });
    return { format: PACKAGE_FORMAT, formatVersion: 1, app: appCode, exportedAt: new Date().toISOString(), source: { environment: this.config.APP_ENVIRONMENT }, ...portable };
  }

  /**
   * Imports a package as a change request of drafts (never published directly: the
   * receiving environment's maker-checker applies). Definitions identical to what is
   * already published are reused, not copied. Unresolvable references stop the import.
   */
  async importPackage(appCode: string, input: unknown, title?: string): Promise<ChangeRequestView> {
    await this.require('designer', appCode);
    const parsed = packageSchema.safeParse(input);
    if (!parsed.success) throw invalid('package_invalid', 'This is not a valid Studio package', parsed.error.issues);
    const pkg = parsed.data;
    if (pkg.app !== appCode) throw invalid('package_app_mismatch', `This package is for app ${pkg.app}`);
    const ids = await this.idsFor(collectRefs(pkg));
    const missing: StudioIssue[] = [];
    for (const kind of ['group', 'user', 'company'] as RefKind[]) {
      for (const ref of collectRefs(pkg)[kind]) if (!ids[kind].has(ref)) missing.push({ severity: 'error', path: kind, message: `${kind} '${ref}' does not exist in this environment` });
    }
    if (missing.length) throw invalid('package_references_missing', 'Some people, groups or companies in the package do not exist here', missing);
    const resolved = refsToIds({ forms: pkg.forms, workflows: pkg.workflows, services: pkg.services }, (kind, ref) => ids[kind].get(ref)) as Pick<StudioPackage, 'forms' | 'workflows' | 'services'>;

    const change = await this.createChange(appCode, { title: title ?? `Import from ${pkg.source?.environment ?? 'another environment'}`, description: `Package exported ${pkg.exportedAt ?? ''}`.trim() }, 'import');
    const formIds = new Map<string, string>();
    const flowIds = new Map<string, string>();
    for (const f of resolved.forms) {
      const pub = (await this.catalog.listFormVersions({ code: f.code })).find((v) => v.status === 'published');
      if (pub && same(pub.schema, f.schema)) {
        formIds.set(f.code, pub.id);
        continue;
      }
      await this.addForm(change.id, f);
      formIds.set(f.code, (await this.itemRows(change.id)).find((i) => i.kind === 'form' && i.definition_code === f.code)!.version_id);
    }
    for (const w of resolved.workflows) {
      const pub = (await this.approvals.listDefinitionVersions({ code: w.code })).find((v) => v.status === 'published');
      const normalized = validateSpec(w.spec).spec;
      if (pub && normalized && same(pub.spec, normalized)) {
        flowIds.set(w.code, pub.id);
        continue;
      }
      await this.addWorkflow(change.id, w);
      flowIds.set(w.code, (await this.itemRows(change.id)).find((i) => i.kind === 'approval' && i.definition_code === w.code)!.version_id);
    }
    for (const s of resolved.services) {
      const formVersionId = formIds.get(s.form);
      if (!formVersionId) throw invalid('package_invalid', `Service ${s.code} uses form ${s.form}, which is not in the package`);
      const approvalDefinitionVersionId = s.workflow ? flowIds.get(s.workflow) : undefined;
      if (s.workflow && !approvalDefinitionVersionId) throw invalid('package_invalid', `Service ${s.code} uses workflow ${s.workflow}, which is not in the package`);
      await this.addService(change.id, {
        code: s.code,
        sysClassName: s.sysClassName,
        name: s.name,
        ...(s.nameAr ? { nameAr: s.nameAr } : {}),
        description: s.description,
        ...(s.descriptionAr ? { descriptionAr: s.descriptionAr } : {}),
        category: s.category,
        ...(s.categoryAr ? { categoryAr: s.categoryAr } : {}),
        ...(s.keywords ? { keywords: s.keywords } : {}),
        formVersionId,
        ...(approvalDefinitionVersionId ? { approvalDefinitionVersionId } : {}),
        defaultPriority: s.defaultPriority,
        ...(s.numberPrefix ? { numberPrefix: s.numberPrefix } : {}),
        typeSettings: s.typeSettings,
        payload: { audience: s.audience, active: s.active },
      });
    }
    await this.audit('package_imported', { appCode, changeId: change.id, detail: { forms: pkg.forms.length, workflows: pkg.workflows.length, services: pkg.services.length, source: pkg.source ?? null } });
    return this.getChange(change.id);
  }

  // ---------------------------------------------------------------- roles and audit

  async assignments(): Promise<unknown[]> {
    if (!(await this.has('admin', null)) && !(await this.has('auditor', null))) throw forbidden('studio_admin_required', 'Only Studio admins and auditors see role assignments');
    const { rows } = await currentTx().query(
      `SELECT a.id, a.role, a.user_id, a.group_id, a.app_code, a.service_code, lower(a.valid) AS valid_from, upper(a.valid) AS valid_until,
              a.reason, a.granted_by, a.revoked_at, a.created_at, u.display_name AS user_name, g.name AS group_name
         FROM app.studio_role_assignment a
         LEFT JOIN app.app_user u ON u.tenant_id = a.tenant_id AND u.id = a.user_id
         LEFT JOIN app.app_group g ON g.tenant_id = a.tenant_id AND g.id = a.group_id
        WHERE a.tenant_id = $1
        ORDER BY (a.revoked_at IS NULL AND upper(a.valid) > now()) DESC, a.created_at DESC LIMIT 500`,
      [user().tenantId],
    );
    return rows.map((r) => ({
      id: r.id, role: r.role, userId: r.user_id, groupId: r.group_id, userName: r.user_name, groupName: r.group_name, appCode: r.app_code, serviceCode: r.service_code,
      validFrom: r.valid_from.toISOString(), validUntil: r.valid_until.toISOString(), reason: r.reason, grantedBy: r.granted_by,
      revokedAt: r.revoked_at?.toISOString() ?? null, active: !r.revoked_at && r.valid_until > new Date() && r.valid_from <= new Date(),
    }));
  }

  async grant(input: unknown): Promise<{ id: string }> {
    const a = parse(grantInput, input);
    if (!(await this.has('admin', null))) throw forbidden('studio_admin_required', 'Only tenant-wide Studio admins grant Studio roles');
    const { tenantId, userId } = user();
    if (a.userId === userId) throw forbidden('self_grant', 'You cannot grant Studio roles to yourself');
    const from = a.validFrom ? new Date(a.validFrom) : new Date();
    const until = new Date(a.validUntil);
    if (until <= from) throw invalid('grant_range_invalid', 'The end must be after the start');
    try {
      const { rows } = await currentTx().query<{ id: string }>(
        `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, group_id, app_code, service_code, valid, reason, granted_by)
         VALUES ($1, $2, $3, $4, $5, $6, tstzrange($7, $8, '[)'), $9, $10) RETURNING id`,
        [tenantId, a.role, a.userId ?? null, a.groupId ?? null, a.appCode ?? null, a.serviceCode ?? null, from, until, a.reason, userId],
      );
      await this.audit('role_granted', { appCode: a.appCode ?? null, detail: { assignmentId: rows[0]!.id, role: a.role, userId: a.userId, groupId: a.groupId, serviceCode: a.serviceCode, validUntil: a.validUntil } });
      return { id: rows[0]!.id };
    } catch (e) {
      if (isPgError(e, '23514', 'studio_role_assignment_range_ck')) throw invalid('grant_range_invalid', 'Design permissions last at most one year');
      if (isPgError(e, '23503')) throw invalid('grant_reference_invalid', 'The user, group or app does not exist');
      throw e;
    }
  }

  async revoke(id: string): Promise<void> {
    if (!(await this.has('admin', null))) throw forbidden('studio_admin_required', 'Only tenant-wide Studio admins revoke Studio roles');
    const { tenantId, userId } = user();
    const r = await currentTx().query(`UPDATE app.studio_role_assignment SET revoked_at = now(), revoked_by = $3 WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL`, [tenantId, id, userId]);
    if (!r.rowCount) throw notFound('Active role assignment');
    await this.audit('role_revoked', { detail: { assignmentId: id } });
  }

  async auditLog(filter: { appCode?: string; changeId?: string; before?: string; limit?: number }) {
    if (filter.appCode) await this.requireAuditOrAny(filter.appCode);
    else if (!(await this.has('admin', null)) && !(await this.has('auditor', null))) throw forbidden('studio_auditor_required', 'Only Studio admins and auditors read the whole audit log');
    const { rows } = await currentTx().query(
      `SELECT a.id, a.at, a.actor_id, u.display_name AS actor_name, a.action, a.app_code, a.change_id, a.entity_kind, a.entity_code, a.detail
         FROM app.studio_audit a JOIN app.app_user u ON u.tenant_id = a.tenant_id AND u.id = a.actor_id
        WHERE a.tenant_id = $1 AND ($2::text IS NULL OR a.app_code = $2) AND ($3::uuid IS NULL OR a.change_id = $3)
          AND ($4::timestamptz IS NULL OR a.at < $4)
        ORDER BY a.at DESC, a.id DESC LIMIT $5`,
      [user().tenantId, filter.appCode ?? null, filter.changeId ?? null, filter.before ?? null, Math.min(Math.max(filter.limit ?? 100, 1), 500)],
    );
    return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), actorId: r.actor_id, actorName: r.actor_name, action: r.action, appCode: r.app_code, changeId: r.change_id, entityKind: r.entity_kind, entityCode: r.entity_code, detail: r.detail }));
  }

  // ---------------------------------------------------------------- internals

  private async runValidation(c: ChangeRow): Promise<StudioIssue[]> {
    const items = await this.itemRows(c.id);
    const issues: StudioIssue[] = [];
    if (!items.length) issues.push({ severity: 'error', path: '', message: 'The change is empty' });
    const inChange = new Set(items.map((i) => i.version_id));
    const usedByServices = new Set<string>();
    for (const i of items.filter((x) => x.kind === 'service')) {
      const ref = { kind: i.kind, code: i.definition_code, versionId: i.version_id };
      const v = await this.catalog.getServiceVersionAdmin(i.version_id);
      if (!v) continue;
      usedByServices.add(v.formVersionId);
      if (v.approvalDefinitionVersionId) usedByServices.add(v.approvalDefinitionVersionId);
      const form = await this.catalog.getFormVersionAdmin(v.formVersionId);
      if (form && form.status !== 'published' && !inChange.has(form.id)) issues.push({ severity: 'error', item: ref, path: 'formVersionId', message: `the form ${form.code} v${form.versionNo} is a draft of another change; open the service and choose a published form or one from this change` });
      if (form?.status === 'retired') issues.push({ severity: 'warning', item: ref, path: 'formVersionId', message: `the form ${form.code} v${form.versionNo} has been replaced by a newer version` });
      if (v.approvalDefinitionVersionId) {
        const flow = await this.approvals.getDefinitionVersion(v.approvalDefinitionVersionId);
        if (flow && flow.status === 'draft' && !inChange.has(flow.id)) issues.push({ severity: 'error', item: ref, path: 'approvalDefinitionVersionId', message: `the workflow ${flow.code} v${flow.versionNo} is a draft of another change; open the service and choose a published flow or one from this change` });
      } else {
        issues.push({ severity: 'warning', item: ref, path: 'approvalDefinitionVersionId', message: 'the service has no approval workflow: requests are approved when submitted' });
      }
      for (const x of await this.catalog.checkServiceVersion(i.version_id)) issues.push({ severity: 'error', item: ref, path: x.path, message: x.message });
      const p = servicePayload.safeParse(i.payload ?? {});
      if (!p.success) issues.push({ severity: 'error', item: ref, path: 'payload', message: 'the audience is not valid' });
      else if (p.data.audience && p.data.audience.length === 0) issues.push({ severity: 'warning', item: ref, path: 'payload.audience', message: 'nobody will see this service in the portal' });
      else if (!p.data.audience && (await this.catalog.getAudience(i.definition_code)).length === 0) issues.push({ severity: 'warning', item: ref, path: 'payload.audience', message: 'no audience is set: nobody will see this service in the portal' });
    }
    for (const i of items.filter((x) => x.kind !== 'service')) {
      const ref = { kind: i.kind, code: i.definition_code, versionId: i.version_id };
      if (i.kind === 'form') {
        const f = await this.catalog.getFormVersionAdmin(i.version_id);
        const check = f ? this.renderer.validateSchema(f.schema) : { issues: [{ path: '', message: 'missing' }] };
        for (const x of check.issues) issues.push({ severity: 'error', item: ref, path: x.path, message: x.message });
      } else {
        const w = await this.approvals.getDefinitionVersion(i.version_id);
        const check = w ? validateSpec(w.spec) : { issues: [{ path: '', message: 'missing' }] };
        for (const x of check.issues) issues.push({ severity: 'error', item: ref, path: x.path, message: x.message });
        if (check.spec) for (const x of await this.approvals.checkReferences(check.spec)) issues.push({ severity: 'error', item: ref, path: x.path, message: x.message });
      }
      if (!usedByServices.has(i.version_id)) {
        issues.push({ severity: 'warning', item: ref, path: '', message: 'no service in this change uses this version; it is published but nobody gets it until a service points to it' });
      }
    }
    return issues;
  }

  private async itemView(i: ItemRow): Promise<ChangeItemView> {
    if (i.kind === 'form') {
      const v = await this.catalog.getFormVersionAdmin(i.version_id);
      const pub = (await this.catalog.listFormVersions({ code: i.definition_code })).find((x) => x.status === 'published' && x.id !== i.version_id);
      return base(i, v?.versionNo ?? 0, v?.status ?? 'missing', { name: v?.name, schema: v?.schema }, pub ? { name: pub.name, schema: pub.schema } : undefined, pub?.versionNo ?? null);
    }
    if (i.kind === 'approval') {
      const v = await this.approvals.getDefinitionVersion(i.version_id);
      const pub = (await this.approvals.listDefinitionVersions({ code: i.definition_code })).find((x) => x.status === 'published' && x.id !== i.version_id);
      return base(i, v?.versionNo ?? 0, v?.status ?? 'missing', { name: v?.name, spec: v?.spec }, pub ? { name: pub.name, spec: pub.spec } : undefined, pub?.versionNo ?? null);
    }
    const v = await this.catalog.getServiceVersionAdmin(i.version_id);
    const pub = (await this.catalog.listServiceVersions({ code: i.definition_code })).find((x) => x.status === 'published' && x.id !== i.version_id);
    const content = (s: ServiceVersionAdmin | undefined | null) =>
      s && {
        name: s.name, nameAr: s.nameAr, description: s.description, descriptionAr: s.descriptionAr, category: s.category, categoryAr: s.categoryAr, keywords: s.keywords,
        formVersionId: s.formVersionId, approvalDefinitionVersionId: s.approvalDefinitionVersionId, defaultPriority: s.defaultPriority, numberPrefix: s.numberPrefix, typeSettings: s.typeSettings };
    return base(i, v?.versionNo ?? 0, v?.status ?? 'missing', { ...content(v), sysClassName: v?.sysClassName }, content(pub) ?? undefined, pub?.versionNo ?? null);

    function base(row: ItemRow, versionNo: number, status: string, after: Record<string, unknown>, before: unknown, publishedVersionNo: number | null): ChangeItemView {
      const comparable = Object.fromEntries(Object.entries(after).filter(([k]) => k !== 'sysClassName'));
      return {
        kind: row.kind, versionId: row.version_id, code: row.definition_code, versionNo, status, addedBy: row.added_by, payload: row.payload,
        content: after, publishedVersionNo, diff: before === undefined ? [] : jsonDiff(before, comparable),
      };
    }
  }

  private async addItem(c: ChangeRow, kind: ItemKind, versionId: string, definitionCode: string, payload: Record<string, unknown> = {}): Promise<void> {
    const { tenantId, userId } = user();
    await currentTx().query(
      `INSERT INTO app.studio_change_item (tenant_id, change_id, kind, version_id, definition_code, payload, added_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tenantId, c.id, kind, versionId, definitionCode, JSON.stringify(payload), userId],
    );
    await this.touched(c, 'item_added', { kind, code: definitionCode, versionId });
  }

  /** Any edit clears the last validation and test run: they described other content. */
  private async touched(c: ChangeRow, action: string, detail: { kind: ItemKind; code: string; versionId: string }): Promise<void> {
    await currentTx().query(`UPDATE app.studio_change_request SET validation = NULL, test_run = NULL WHERE tenant_id = $1 AND id = $2`, [user().tenantId, c.id]);
    await this.audit(action, { appCode: c.app_code, changeId: c.id, entityKind: detail.kind, entityCode: detail.code, detail: { versionId: detail.versionId } });
  }

  private async editableChange(changeId: string): Promise<ChangeRow> {
    const c = await this.changeRow(changeId, true);
    await this.require('designer', c.app_code);
    if (c.status !== 'draft') throw conflict('change_not_draft', c.status === 'in_review' ? 'The change is in review; take it back to draft to edit it' : `The change is ${c.status}`);
    return c;
  }

  private async changeRow(id: string, lock = false): Promise<ChangeRow> {
    const { rows } = await currentTx().query<ChangeRow>(`SELECT * FROM app.studio_change_request WHERE tenant_id = $1 AND id = $2 ${lock ? 'FOR UPDATE' : ''}`, [user().tenantId, id]);
    if (!rows[0]) throw notFound('Change request');
    return rows[0];
  }

  private async itemRows(changeId: string): Promise<ItemRow[]> {
    const { rows } = await currentTx().query<ItemRow>(
      `SELECT kind, version_id, definition_code, payload, added_by FROM app.studio_change_item WHERE tenant_id = $1 AND change_id = $2
        ORDER BY CASE kind WHEN 'form' THEN 1 WHEN 'approval' THEN 2 ELSE 3 END, definition_code`,
      [user().tenantId, changeId],
    );
    return rows;
  }

  /** Version ids of drafts that belonged to a change (from the audit trail), for clean-up on withdraw. */
  private async itemRowsWithDeleted(changeId: string, kind: ItemKind): Promise<string[]> {
    const { rows } = await currentTx().query<{ version_id: string }>(
      `SELECT DISTINCT detail ->> 'versionId' AS version_id FROM app.studio_audit
        WHERE tenant_id = $1 AND change_id = $2 AND action = 'item_added' AND entity_kind = $3`,
      [user().tenantId, changeId, kind],
    );
    return rows.map((r) => r.version_id);
  }

  private async setStatus(changeId: string, status: string): Promise<void> {
    // Back to draft (or withdrawn) clears the last review; its comment stays visible to the author.
    await currentTx().query(
      `UPDATE app.studio_change_request SET status = $3,
              reviewed_by = CASE WHEN $3 IN ('draft', 'withdrawn') THEN NULL ELSE reviewed_by END,
              reviewed_at = CASE WHEN $3 IN ('draft', 'withdrawn') THEN NULL ELSE reviewed_at END
        WHERE tenant_id = $1 AND id = $2`,
      [user().tenantId, changeId, status],
    );
  }

  private async review(changeId: string, status: 'published' | 'rejected', comment: string): Promise<void> {
    try {
      await currentTx().query(
        `UPDATE app.studio_change_request SET status = $3, reviewed_by = $4, reviewed_at = now(), review_comment = $5 WHERE tenant_id = $1 AND id = $2`,
        [user().tenantId, changeId, status, user().userId, comment],
      );
    } catch (e) {
      if (isPgError(e, '23514', 'studio_change_request_maker_checker_ck')) throw forbidden('maker_checker', 'The author of a change cannot review it');
      throw e;
    }
  }

  private async audit(action: string, a: { appCode?: string | null; changeId?: string; entityKind?: string; entityCode?: string; detail?: unknown }): Promise<void> {
    const { tenantId, userId } = user();
    await currentTx().query(
      `INSERT INTO app.studio_audit (tenant_id, actor_id, action, app_code, change_id, entity_kind, entity_code, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [tenantId, userId, action, a.appCode ?? null, a.changeId ?? null, a.entityKind ?? null, a.entityCode ?? null, JSON.stringify(a.detail ?? {})],
    );
  }

  private async has(role: StudioRole, app: string | null, service: string | null = null): Promise<boolean> {
    const { rows } = await currentTx().query<{ ok: boolean }>(`SELECT app.studio_has_role($1, $2, $3) AS ok`, [role, app, service]);
    return rows[0]?.ok === true;
  }

  private async isTenantAdmin(): Promise<boolean> {
    return this.has('admin', null);
  }

  /** The user holds `role` for this app (and service). A NULL app (definition made outside the Studio) needs a tenant-wide grant. */
  private async require(role: StudioRole, app: string | null, service: string | null = null): Promise<void> {
    if (!(await this.has(role, app, service))) {
      const label = { admin: 'Studio admin', designer: 'Service Designer', publisher: 'Publisher', auditor: 'Auditor' }[role];
      throw forbidden(`studio_${role}_required`, `You need the ${label} role for ${service ?? app ?? 'all apps'}`);
    }
  }

  /** Read access: any Studio role in scope. */
  private async requireAny(app: string | null, service: string | null = null): Promise<void> {
    for (const r of ['designer', 'publisher', 'auditor'] as const) if (await this.has(r, app, service)) return;
    throw forbidden('studio_access_required', 'You have no Studio access to this app');
  }

  /** Any Studio grant at all, whatever its scope. */
  private async requireSomeRole(): Promise<void> {
    const { tenantId, userId } = user();
    const { rowCount } = await currentTx().query(`SELECT 1 FROM app.studio_grants($1, $2, now()) LIMIT 1`, [tenantId, userId]);
    if (!rowCount) throw forbidden('studio_access_required', 'You have no Studio access');
  }

  private async requireAuditOrAny(app: string): Promise<void> {
    return this.requireAny(app);
  }

  private async classesOf(appCode: string): Promise<string[]> {
    const { rows } = await currentTx().query<{ sys_class_name: string }>(`SELECT sys_class_name FROM app.class_registry WHERE app_code = $1`, [appCode]);
    if (!rows.length) {
      const a = await currentTx().query(`SELECT 1 FROM app.app_registry WHERE code = $1`, [appCode]);
      if (!a.rowCount) throw notFound('App');
    }
    return rows.map((r) => r.sys_class_name);
  }

  private async appOfClass(sysClassName: string): Promise<string> {
    const { rows } = await currentTx().query<{ app_code: string }>(`SELECT app_code FROM app.class_registry WHERE sys_class_name = $1`, [sysClassName]);
    if (!rows[0]) throw notFound('Task class');
    return rows[0].app_code;
  }

  private async assertServiceInApp(serviceCode: string, appCode: string): Promise<void> {
    const v = await this.catalog.listServiceVersions({ code: serviceCode, sysClassNames: await this.classesOf(appCode) });
    if (!v.length) throw notFound('Service');
  }

  /** A form or workflow code is owned by one app; another app's code cannot be reused. */
  private async assertDefinitionInApp(kind: 'form' | 'approval', definitionCode: string, appCode: string): Promise<void> {
    const existing = kind === 'form' ? await this.catalog.listFormVersions({ code: definitionCode }) : await this.approvals.listDefinitionVersions({ code: definitionCode });
    const owner = existing[0]?.appCode;
    if (existing.length && owner !== appCode) {
      if (owner === null && (await this.isTenantAdmin())) return;
      if (kind === 'approval' && (existing[0] as DefinitionVersionView).shared) throw forbidden('shared_scenario_admin_only', `${definitionCode} is a shared approval scenario: only a Studio admin can change it`);
      throw conflict('definition_owned_elsewhere', `The code ${definitionCode} is already used by ${owner ?? 'a definition made outside the Studio'}`);
    }
  }

  private async userNames(ids: string[]): Promise<Record<string, string>> {
    if (!ids.length) return {};
    const { rows } = await currentTx().query<{ id: string; display_name: string }>(`SELECT id, display_name FROM app.app_user WHERE tenant_id = $1 AND id = ANY ($2::uuid[])`, [user().tenantId, ids]);
    return Object.fromEntries(rows.map((r) => [r.id, r.display_name]));
  }

  /** id -> portable reference (group: IdP id or name; user: email; company: code). */
  private async namesFor(ids: Record<RefKind, Set<string>>): Promise<Record<RefKind, Map<string, string>>> {
    const tx: PoolClient = currentTx();
    const t = user().tenantId;
    const valid = (s: Set<string>) => [...s].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
    const g = await tx.query<{ id: string; ref: string }>(`SELECT id, coalesce(external_id, name) AS ref FROM app.app_group WHERE tenant_id = $1 AND id = ANY ($2::uuid[])`, [t, valid(ids.group)]);
    const u = await tx.query<{ id: string; ref: string }>(`SELECT id, email AS ref FROM app.app_user WHERE tenant_id = $1 AND id = ANY ($2::uuid[])`, [t, valid(ids.user)]);
    const c = await tx.query<{ id: string; ref: string }>(`SELECT id, code AS ref FROM app.company WHERE tenant_id = $1 AND id = ANY ($2::uuid[])`, [t, valid(ids.company)]);
    const m = (rows: { id: string; ref: string }[]) => new Map(rows.map((r) => [r.id, r.ref]));
    return { group: m(g.rows), user: m(u.rows), company: m(c.rows) };
  }

  /** Portable reference -> id in this environment. */
  private async idsFor(refs: Record<RefKind, Set<string>>): Promise<Record<RefKind, Map<string, string>>> {
    const tx = currentTx();
    const t = user().tenantId;
    const g = await tx.query<{ id: string; ref: string }>(
      `SELECT DISTINCT ON (r.ref) g.id, r.ref FROM unnest($2::text[]) AS r(ref)
         JOIN app.app_group g ON g.tenant_id = $1 AND (g.external_id = r.ref OR g.name = r.ref)
        ORDER BY r.ref, (g.external_id = r.ref) DESC, g.active DESC`,
      [t, [...refs.group]],
    );
    const u = await tx.query<{ id: string; ref: string }>(`SELECT id, email AS ref FROM app.app_user WHERE tenant_id = $1 AND email = ANY ($2::text[])`, [t, [...refs.user]]);
    const c = await tx.query<{ id: string; ref: string }>(`SELECT id, code AS ref FROM app.company WHERE tenant_id = $1 AND code = ANY ($2::text[])`, [t, [...refs.company]]);
    const m = (rows: { id: string; ref: string }[]) => new Map(rows.map((r) => [r.ref, r.id]));
    return { group: m(g.rows), user: m(u.rows), company: m(c.rows) };
  }
}

function user(): { tenantId: string; userId: string } {
  const c = currentDbContext();
  if (!c.userId) throw forbidden('user_required', 'The Studio needs a signed-in user');
  return { tenantId: c.tenantId, userId: c.userId };
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw invalid('studio_input_invalid', 'Studio input is not valid', r.error.issues);
  return r.data;
}

function changeView(r: ChangeRow): Omit<ChangeRequestView, 'items'> {
  return {
    id: r.id, appCode: r.app_code, title: r.title, description: r.description, status: r.status, origin: r.origin, createdBy: r.created_by,
    createdAt: r.created_at.toISOString(), submittedAt: r.submitted_at?.toISOString() ?? null, reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at?.toISOString() ?? null, assignedReviewer: r.assigned_reviewer ?? null,
    reviewComment: r.review_comment, validation: r.validation, testRun: r.test_run, version: r.version,
  };
}

/** Same content regardless of key order. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  return v;
}
