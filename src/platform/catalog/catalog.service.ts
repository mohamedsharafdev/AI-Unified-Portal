import { Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApprovalService, validateSpec } from '../approval/public-api';
import { accessStageKeys, fieldKeys, type FormSchema, type PrefillValues, RendererService, type ResolvedField } from '../renderer/public-api';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { TypeSettingsRegistry } from './type-settings';

const code = z.string().regex(/^[a-z][a-z0-9_.-]{1,99}$/);

const appCode = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/);

export const formVersionInput = z.object({ code, name: z.string().trim().min(1).max(200), schema: z.unknown(), appCode: appCode.optional() });

const keyword = z.string().trim().min(1).max(60);
export const serviceKeywords = z.object({ en: z.array(keyword).max(30).default([]), ar: z.array(keyword).max(30).default([]) }).strict();
export type ServiceKeywords = z.infer<typeof serviceKeywords>;

/**
 * Two to five capital letters, like the request types' own prefixes (REQ), or two parts of 2 to 5
 * letters each, department then service (HR-LV, FIN-PROC), numbered by year: FIN-PROC-2026-00123. Shared prefixes share one counter.
 */
export const numberPrefix = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^([A-Z]{2,5}|[A-Z]{2,5}-[A-Z]{2,5})$/, 'Use two parts of 2 to 5 letters (such as HR-LV or FIN-PROC), or 2 to 5 letters, A to Z'));

export const serviceVersionInput = z.object({
  code,
  sysClassName: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/),
  name: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).default(''),
  descriptionAr: z.string().max(4000).optional(),
  category: z.string().trim().min(1).max(100),
  categoryAr: z.string().trim().min(1).max(100).optional(),
  /** Words and synonyms people use for this service, per language (search; the Phase 6 assistant). */
  keywords: serviceKeywords.default({ en: [], ar: [] }),
  formVersionId: z.uuid(),
  approvalDefinitionVersionId: z.uuid().optional(),
  defaultPriority: z.number().int().min(1).max(5).default(4),
  /** Reference prefix for this service's requests (LV gives LV0000001); none uses the request type's own. */
  numberPrefix: numberPrefix.nullish(),
  typeSettings: z.record(z.string(), z.unknown()).default({}),
});

export const audienceInput = z
  .array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('everyone') }),
      z.object({ kind: z.literal('group'), groupId: z.uuid() }),
      z.object({ kind: z.literal('role'), role: z.string().min(1).max(100) }),
      z.object({ kind: z.literal('company'), companyId: z.uuid() }),
    ]),
  )
  .max(200);

export interface CatalogItem {
  code: string;
  serviceVersionId: string;
  versionNo: number;
  name: string;
  category: string;
  description: string;
  sysClassName: string;
  /** The application (module) the service belongs to, for grouping the catalog. */
  module?: { code: string; name: string };
  /** Search words and synonyms in both languages (the catalog filters on them). */
  keywords?: string[];
}

/** A service with how much it is used (see CatalogService.popular). */
export interface PopularService extends CatalogItem {
  recent: number;
  previous: number;
  medianHours: number | null;
  mine: number;
}

export interface PublishedService extends CatalogItem {
  formVersionId: string;
  form: FormSchema;
  approvalDefinitionVersionId: string | null;
  defaultPriority: number;
  /** The reference prefix of this service's requests, or null for the request type's own. */
  numberPrefix: string | null;
  /** The service's id (requests record it, for usage figures). */
  serviceId: string;
  /** Per-type settings of the service version (validated by the type's registered validator). */
  typeSettings: Record<string, unknown>;
}

/** Visible-service predicate, shared by listing, detail and search (one definition of "who sees what"). */
export const VISIBLE_SERVICE_SQL = `
  s.active AND EXISTS (
    SELECT 1 FROM app.service_audience a
     WHERE a.tenant_id = s.tenant_id AND a.service_id = s.id
       AND (a.kind = 'everyone'
            OR (a.kind = 'group' AND a.group_id = ANY ((SELECT app.ctx_groups())::uuid[]))
            OR (a.kind = 'role' AND a.role = ANY ((SELECT app.ctx_roles())::text[]))
            OR (a.kind = 'company' AND a.company_id = ANY ((SELECT app.ctx_companies())::uuid[]))))`;

/**
 * Service catalog. Services and forms are versioned definitions: drafts are
 * edited, a different person publishes (maker-checker), a published version
 * is frozen and the previous one is retired. A request keeps the version it
 * was created from. Visibility is per audience (everyone, group, role, company).
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly renderer: RendererService,
    private readonly approvals: ApprovalService,
    @Optional() private readonly typeSettings: TypeSettingsRegistry = new TypeSettingsRegistry(),
  ) {}

  async createFormVersion(input: unknown): Promise<{ formId: string; versionId: string; versionNo: number }> {
    const { tenantId, userId } = ctx();
    const a = parse(formVersionInput, input);
    const check = this.renderer.validateSchema(a.schema);
    if (!check.schema) throw invalid('form_invalid', 'Form definition is not valid', check.issues);
    const tx = currentTx();
    return guardWrite(async () => {
      const f = await tx.query<{ id: string }>(
        `INSERT INTO app.form_definition (tenant_id, code, name, app_code) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name, app_code = coalesce(app.form_definition.app_code, EXCLUDED.app_code)
         RETURNING id`,
        [tenantId, a.code, a.name, a.appCode ?? null],
      );
      const formId = f.rows[0]!.id;
      await tx.query(`SELECT 1 FROM app.form_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, formId]);
      const v = await tx.query<{ id: string; version_no: number }>(
        `INSERT INTO app.form_version (tenant_id, form_id, version_no, schema, created_by)
         SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4 FROM app.form_version WHERE tenant_id = $1 AND form_id = $2
         RETURNING id, version_no`,
        [tenantId, formId, JSON.stringify(a.schema), userId],
      );
      return { formId, versionId: v.rows[0]!.id, versionNo: v.rows[0]!.version_no };
    });
  }

  async publishFormVersion(versionId: string): Promise<void> {
    const tx = currentTx();
    const { tenantId, userId } = ctx();
    const { rows } = await tx.query<{ form_id: string; schema: unknown; status: string }>(
      `SELECT form_id, schema, status FROM app.form_version WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, versionId],
    );
    const row = rows[0];
    if (!row || row.status !== 'draft') throw notFound('Draft form version');
    // Re-validate: field types registered in code may have changed since the draft was saved.
    const check = this.renderer.validateSchema(row.schema);
    if (!check.schema) throw invalid('form_invalid', 'Form definition is not valid', check.issues);
    await publish(tx, 'form_version', 'form_id', row.form_id, versionId, tenantId, userId);
  }

  async createServiceVersion(input: unknown): Promise<{ serviceId: string; versionId: string; versionNo: number }> {
    const { tenantId, userId } = ctx();
    const a = parse(serviceVersionInput, input);
    const ts = this.typeSettings.validate(a.sysClassName, a.typeSettings);
    if (!ts.settings) throw invalid('type_settings_invalid', 'Service settings for this request type are not valid', ts.issues);
    const tx = currentTx();
    return guardWrite(async () => {
      const s = await tx.query<{ id: string; sys_class_name: string }>(
        `INSERT INTO app.service (tenant_id, code, sys_class_name) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, code) DO UPDATE SET code = EXCLUDED.code RETURNING id, sys_class_name`,
        [tenantId, a.code, a.sysClassName],
      );
      const svc = s.rows[0]!;
      if (svc.sys_class_name !== a.sysClassName) {
        throw conflict('service_class_fixed', 'A service cannot change its task class; create a new service');
      }
      await tx.query(`SELECT 1 FROM app.service WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, svc.id]);
      const v = await tx.query<{ id: string; version_no: number }>(
        `INSERT INTO app.service_version (tenant_id, service_id, version_no, name, name_ar, description, category,
                                          form_version_id, approval_definition_version_id, default_priority, type_settings, created_by,
                                          description_ar, category_ar, keywords, number_prefix)
         SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
           FROM app.service_version WHERE tenant_id = $1 AND service_id = $2
         RETURNING id, version_no`,
        [tenantId, svc.id, a.name, a.nameAr ?? null, a.description, a.category, a.formVersionId, a.approvalDefinitionVersionId ?? null, a.defaultPriority, JSON.stringify(ts.settings), userId,
         a.descriptionAr || null, a.categoryAr ?? null, JSON.stringify(a.keywords), a.numberPrefix ?? null],
      );
      return { serviceId: svc.id, versionId: v.rows[0]!.id, versionNo: v.rows[0]!.version_no };
    });
  }

  /** Publishes a service version. Its form and approval flow must already be published (no half-released service). */
  async publishServiceVersion(versionId: string): Promise<void> {
    const tx = currentTx();
    const { tenantId, userId } = ctx();
    const { rows } = await tx.query<{ service_id: string; status: string; form_status: string; approval_definition_version_id: string | null }>(
      `SELECT sv.service_id, sv.status, fv.status AS form_status, sv.approval_definition_version_id
         FROM app.service_version sv JOIN app.form_version fv ON fv.tenant_id = sv.tenant_id AND fv.id = sv.form_version_id
        WHERE sv.tenant_id = $1 AND sv.id = $2 FOR UPDATE OF sv`,
      [tenantId, versionId],
    );
    const row = rows[0];
    if (!row || row.status !== 'draft') throw notFound('Draft service version');
    if (row.form_status !== 'published') throw conflict('form_not_published', 'Publish the form version before the service');
    if (row.approval_definition_version_id) {
      const st = await this.approvals.definitionVersionStatus(row.approval_definition_version_id);
      if (st !== 'published') throw conflict('approval_not_published', 'Publish the approval definition before the service');
    }
    const issues = await this.checkServiceVersion(versionId);
    if (issues.length) throw invalid('service_invalid', 'The service does not fit together', issues);
    await publish(tx, 'service_version', 'service_id', row.service_id, versionId, tenantId, userId);
  }

  /** Replaces the audience of a service. An empty list hides it from everyone. */
  async setAudience(serviceCode: string, input: unknown): Promise<void> {
    const { tenantId } = ctx();
    const list = parse(audienceInput, input);
    const tx = currentTx();
    const id = await this.serviceId(tx, tenantId, serviceCode);
    await guardWrite(async () => {
      await tx.query(`DELETE FROM app.service_audience WHERE tenant_id = $1 AND service_id = $2`, [tenantId, id]);
      for (const a of list) {
        await tx.query(
          `INSERT INTO app.service_audience (tenant_id, service_id, kind, group_id, role, company_id) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT DO NOTHING`,
          [tenantId, id, a.kind, a.kind === 'group' ? a.groupId : null, a.kind === 'role' ? a.role : null, a.kind === 'company' ? a.companyId : null],
        );
      }
    });
  }

  async setActive(serviceCode: string, active: boolean): Promise<void> {
    const tx = currentTx();
    const { tenantId } = ctx();
    const id = await this.serviceId(tx, tenantId, serviceCode);
    await guardWrite(() => tx.query(`UPDATE app.service SET active = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, id, active]));
  }

  /** Services the current user may request: latest published version of each active, visible service. */
  async listVisible(locale: string, category?: string): Promise<CatalogItem[]> {
    const { rows } = await currentTx().query<ServiceRow>(
      `${LATEST_VISIBLE}
        AND ($2::text IS NULL OR sv.category = $2)
      ORDER BY module_name, category, display_name, s.code`,
      [locale, category ?? null],
    );
    return rows.map(item);
  }

  /**
   * The most requested services the user may request, tenant-wide: requests sent in the last
   * `days`, the same span before (for the trend), the usual time to close, and how often the
   * user sent it. Counts only; a service nobody used in the two spans is left out.
   */
  async popular(locale: string, limit = 5, days = 30): Promise<PopularService[]> {
    const { rows } = await currentTx().query<ServiceRow & { recent: string; previous: string; median_hours: string | null; mine: string }>(
      `SELECT x.*, p.recent, p.previous, p.median_hours,
              (SELECT count(*) FROM app.task t
                WHERE t.tenant_id = (SELECT app.ctx_tenant()) AND t.service_id = x.service_id
                  AND t.opened_by = (SELECT app.ctx_user()) AND t.number IS NOT NULL AND t.deleted_at IS NULL) AS mine
         FROM (${LATEST_VISIBLE}) x
         JOIN app.service_popularity($2) p ON p.service_id = x.service_id
        WHERE p.recent + p.previous > 0
        ORDER BY p.recent DESC, p.previous DESC, x.display_name
        LIMIT $3`,
      [locale, days, Math.min(Math.max(limit, 1), 20)],
    );
    return rows.map((r) => ({
      ...item(r),
      recent: Number(r.recent),
      previous: Number(r.previous),
      medianHours: r.median_hours === null ? null : Number(r.median_hours),
      mine: Number(r.mine),
    }));
  }

  /** One visible service with its form, resolved for display (defaults, visibility). */
  /**
   * A visible service with its form: the definition (the portal runs its show/hide and
   * required rules with the shared form runtime) and the fields resolved for an empty form.
   */
  async getVisible(serviceCode: string, locale: string, prefill: PrefillValues = {}): Promise<CatalogItem & { form: FormSchema; fields: ResolvedField[] }> {
    const p = await this.getPublished(serviceCode, locale);
    return { ...withoutInternals(p), form: p.form, fields: this.renderer.resolve(p.form, {}, prefill) };
  }

  /** The published version a new request is created from. Not found when the user cannot see the service. */
  async getPublished(serviceCode: string, locale = 'en'): Promise<PublishedService> {
    const { rows } = await currentTx().query<ServiceRow>(`${LATEST_VISIBLE} AND s.code = $2`, [locale, serviceCode]);
    const r = rows[0];
    if (!r) throw notFound('Service');
    const check = this.renderer.validateSchema(r.schema);
    if (!check.schema) throw invalid('form_invalid', 'The published form of this service is not valid', check.issues);
    return {
      ...item(r),
      formVersionId: r.form_version_id,
      form: check.schema,
      approvalDefinitionVersionId: r.approval_definition_version_id,
      defaultPriority: r.default_priority,
      numberPrefix: r.number_prefix ?? null,
      serviceId: r.service_id,
      typeSettings: r.type_settings ?? {},
    };
  }

  /**
   * A specific service version, published or retired, for a request that was
   * started from it (drafts and running requests keep their version).
   */
  async getVersion(serviceVersionId: string, locale = 'en'): Promise<PublishedService & { status: string }> {
    const { rows } = await currentTx().query<ServiceRow>(
      `SELECT s.id AS service_id, s.code, s.sys_class_name, sv.id AS service_version_id, sv.version_no,
              CASE WHEN $2 = 'ar' AND sv.category_ar IS NOT NULL THEN sv.category_ar ELSE sv.category END AS category,
              CASE WHEN $2 = 'ar' AND sv.description_ar IS NOT NULL THEN sv.description_ar ELSE sv.description END AS description,
              CASE WHEN $2 = 'ar' AND sv.name_ar IS NOT NULL THEN sv.name_ar ELSE sv.name END AS display_name,
              sv.form_version_id, sv.approval_definition_version_id, sv.default_priority, sv.number_prefix, sv.type_settings, sv.status, fv.schema
         FROM app.service_version sv
         JOIN app.service s ON s.tenant_id = sv.tenant_id AND s.id = sv.service_id
         JOIN app.form_version fv ON fv.tenant_id = sv.tenant_id AND fv.id = sv.form_version_id
        WHERE sv.tenant_id = (SELECT app.ctx_tenant()) AND sv.id = $1 AND sv.status <> 'draft'`,
      [serviceVersionId, locale],
    );
    const r = rows[0];
    if (!r) throw notFound('Service version');
    const check = this.renderer.validateSchema(r.schema);
    if (!check.schema) throw invalid('form_invalid', 'The form of this service version is not valid', check.issues);
    return {
      ...item(r),
      formVersionId: r.form_version_id,
      form: check.schema,
      approvalDefinitionVersionId: r.approval_definition_version_id,
      defaultPriority: r.default_priority,
      numberPrefix: r.number_prefix ?? null,
      serviceId: r.service_id,
      typeSettings: r.type_settings ?? {},
      status: r.status ?? 'published',
    };
  }

  /** Visible services whose name matches q (trigram, typo tolerant), best first. For global search. */
  async searchVisible(q: string, locale: string, limit: number): Promise<CatalogItem[]> {
    const { rows } = await currentTx().query<ServiceRow>(
      `SELECT * FROM (${LATEST_VISIBLE}) x
        WHERE x.name ILIKE '%' || $2 || '%' OR x.name_ar ILIKE '%' || $2 || '%'
           OR word_similarity($2, x.name) > 0.4 OR word_similarity($2, coalesce(x.name_ar, '')) > 0.4
           OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(x.keywords -> 'en', '[]') || coalesce(x.keywords -> 'ar', '[]')) k
                       WHERE k ILIKE '%' || $2 || '%' OR word_similarity($2, k) > 0.5)
        ORDER BY greatest(word_similarity($2, x.name), word_similarity($2, coalesce(x.name_ar, ''))) DESC, x.code
        LIMIT $3`,
      [locale, q.replace(/[\\%_]/g, (c) => `\\${c}`), limit],
    );
    return rows.map(item);
  }

  /** Values for pre-filled fields from a user's SSO profile (brief 6.1: name, employee id, branch, department). */
  /** A service's code and task class by id, for areas that key their own rows by service (documents). */
  async serviceRef(serviceId: string): Promise<{ id: string; code: string; sysClassName: string } | null> {
    const { rows } = await currentTx().query<{ id: string; code: string; sys_class_name: string }>(
      `SELECT id, code, sys_class_name FROM app.service WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1`,
      [serviceId],
    );
    const r = rows[0];
    return r ? { id: r.id, code: r.code, sysClassName: r.sys_class_name } : null;
  }

  async prefillFor(userId: string | undefined): Promise<PrefillValues> {
    if (!userId) return {};
    const { rows } = await currentTx().query<{ display_name: string; email: string; profile: Record<string, string>; profile_extra: Record<string, string> }>(
      `SELECT display_name, email, profile, profile_extra FROM app.app_user WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1`,
      [userId],
    );
    const u = rows[0];
    if (!u) return {};
    return {
      'requester.displayName': u.display_name,
      'requester.email': u.email,
      'requester.employeeId': u.profile.employeeId,
      'requester.department': u.profile.department,
      'requester.branch': u.profile.branch,
      'requester.jobTitle': u.profile.jobTitle,
      ...Object.fromEntries(Object.entries(u.profile_extra ?? {}).map(([k, v]) => [`requester.custom.${k}`, v])),
    };
  }

  // ---------------------------------------------------------------- Studio support (definitions as data)

  /**
   * Whether a service version fits together: its type settings, the form's stage rules
   * against the workflow's stages, the workflow's field references against the form
   * ("deleted fields in use"), and the workflow's approvers ("missing approvers").
   */
  async checkServiceVersion(versionId: string): Promise<CatalogIssue[]> {
    const v = await this.getServiceVersionAdmin(versionId);
    if (!v) throw notFound('Service version');
    const issues: CatalogIssue[] = [];
    const ts = this.typeSettings.validate(v.sysClassName, v.typeSettings);
    issues.push(...ts.issues.map((i) => ({ path: `service.typeSettings${i.path ? `.${i.path}` : ''}`, message: i.message })));
    const form = await this.getFormVersionAdmin(v.formVersionId);
    const check = form ? this.renderer.validateSchema(form.schema) : { issues: [{ path: '', message: 'form version not found' }] };
    if (!check.schema) {
      issues.push(...check.issues.map((i) => ({ path: `form.${i.path}`, message: i.message })));
      return issues;
    }
    const formIssues = this.typeSettings.checkAgainstForm(v.sysClassName, v.typeSettings, check.schema.fields);
    issues.push(...formIssues.map((i) => ({ path: `service.typeSettings${i.path ? `.${i.path}` : ''}`, message: i.message })));
    const stageRefs = accessStageKeys(check.schema);
    if (v.approvalDefinitionVersionId) {
      const flow = await this.approvals.getDefinitionVersion(v.approvalDefinitionVersionId);
      if (!flow) return [...issues, { path: 'service.approvalDefinitionVersionId', message: 'approval flow not found' }];
      const spec = validateSpec(flow.spec, fieldKeys(check.schema));
      issues.push(...spec.issues.map((i) => ({ path: `workflow.${i.path}`, message: i.message })));
      const keys = new Set(flow.spec.stages.map((s) => s.key));
      for (const k of stageRefs) if (!keys.has(k)) issues.push({ path: `form.access.stages.${k}`, message: `stage '${k}' is not in the approval flow` });
      if (spec.spec) issues.push(...(await this.approvals.checkReferences(spec.spec)).map((i) => ({ path: `workflow.${i.path}`, message: i.message })));
    } else if (stageRefs.length) {
      issues.push({ path: 'form.access.stages', message: 'the form has stage rules but the service has no approval flow' });
    }
    return issues;
  }

  async getServiceVersionAdmin(versionId: string): Promise<ServiceVersionAdmin | null> {
    const { rows } = await currentTx().query<ServiceVersionAdminRow>(`${SERVICE_ADMIN_SQL} WHERE sv.tenant_id = (SELECT app.ctx_tenant()) AND sv.id = $1`, [versionId]);
    return rows[0] ? serviceAdmin(rows[0]) : null;
  }

  /** Versions of services (all states), newest first per service. Filter by task classes and/or service code. */
  async listServiceVersions(filter: { sysClassNames?: string[]; code?: string }): Promise<ServiceVersionAdmin[]> {
    const { rows } = await currentTx().query<ServiceVersionAdminRow>(
      `${SERVICE_ADMIN_SQL}
        WHERE sv.tenant_id = (SELECT app.ctx_tenant())
          AND ($1::text[] IS NULL OR s.sys_class_name = ANY ($1::text[]))
          AND ($2::text IS NULL OR s.code = $2)
        ORDER BY s.code, sv.version_no DESC`,
      [filter.sysClassNames ?? null, filter.code ?? null],
    );
    return rows.map(serviceAdmin);
  }

  async getFormVersionAdmin(versionId: string): Promise<FormVersionAdmin | null> {
    const { rows } = await currentTx().query<FormVersionAdminRow>(`${FORM_ADMIN_SQL} WHERE fv.tenant_id = (SELECT app.ctx_tenant()) AND fv.id = $1`, [versionId]);
    return rows[0] ? formAdmin(rows[0]) : null;
  }

  async listFormVersions(filter: { appCode?: string | null; code?: string }): Promise<FormVersionAdmin[]> {
    const { rows } = await currentTx().query<FormVersionAdminRow>(
      `${FORM_ADMIN_SQL}
        WHERE fv.tenant_id = (SELECT app.ctx_tenant())
          AND ($1::boolean IS FALSE OR f.app_code IS NOT DISTINCT FROM $2)
          AND ($3::text IS NULL OR f.code = $3)
        ORDER BY f.code, fv.version_no DESC`,
      [filter.appCode !== undefined, filter.appCode ?? null, filter.code ?? null],
    );
    return rows.map(formAdmin);
  }

  async updateFormDraft(versionId: string, schema: unknown, name?: string): Promise<void> {
    const { tenantId } = ctx();
    const check = this.renderer.validateSchema(schema);
    if (!check.schema) throw invalid('form_invalid', 'Form definition is not valid', check.issues);
    const tx = currentTx();
    await guardWrite(async () => {
      const r = await tx.query<{ form_id: string }>(
        `UPDATE app.form_version SET schema = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'draft' RETURNING form_id`,
        [tenantId, versionId, JSON.stringify(schema)],
      );
      if (!r.rows[0]) throw notFound('Draft form version');
      if (name) await tx.query(`UPDATE app.form_definition SET name = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, r.rows[0].form_id, name]);
    });
  }

  async updateServiceDraft(versionId: string, input: unknown): Promise<void> {
    const { tenantId } = ctx();
    const current = await this.getServiceVersionAdmin(versionId);
    if (!current || current.status !== 'draft') throw notFound('Draft service version');
    const a = parse(serviceVersionInput.omit({ code: true, sysClassName: true }), input);
    const ts = this.typeSettings.validate(current.sysClassName, a.typeSettings);
    if (!ts.settings) throw invalid('type_settings_invalid', 'Service settings for this request type are not valid', ts.issues);
    await guardWrite(() =>
      currentTx().query(
        `UPDATE app.service_version SET name = $3, name_ar = $4, description = $5, category = $6, form_version_id = $7,
                approval_definition_version_id = $8, default_priority = $9, type_settings = $10,
                description_ar = $11, category_ar = $12, keywords = $13, number_prefix = $14
          WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`,
        [tenantId, versionId, a.name, a.nameAr ?? null, a.description, a.category, a.formVersionId, a.approvalDefinitionVersionId ?? null, a.defaultPriority, JSON.stringify(ts.settings),
         a.descriptionAr || null, a.categoryAr ?? null, JSON.stringify(a.keywords), a.numberPrefix ?? null],
      ),
    );
  }

  async deleteDraft(kind: 'form' | 'service', versionId: string): Promise<void> {
    const { tenantId } = ctx();
    const table = kind === 'form' ? 'form_version' : 'service_version';
    const r = await guardWrite(() => currentTx().query(`DELETE FROM app.${table} WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`, [tenantId, versionId]));
    if (r.rowCount === 0) throw notFound('Draft version');
  }

  /** Who sees a service (for the Studio and for export). */
  async getAudience(serviceCode: string): Promise<z.infer<typeof audienceInput>> {
    const { rows } = await currentTx().query<{ kind: string; group_id: string | null; role: string | null; company_id: string | null }>(
      `SELECT a.kind, a.group_id, a.role, a.company_id FROM app.service_audience a JOIN app.service s ON s.tenant_id = a.tenant_id AND s.id = a.service_id
        WHERE s.tenant_id = (SELECT app.ctx_tenant()) AND s.code = $1 ORDER BY a.kind, a.created_at`,
      [serviceCode],
    );
    return rows.map((r) =>
      r.kind === 'group' ? { kind: 'group' as const, groupId: r.group_id! } : r.kind === 'role' ? { kind: 'role' as const, role: r.role! } : r.kind === 'company' ? { kind: 'company' as const, companyId: r.company_id! } : { kind: 'everyone' as const },
    );
  }

  /**
   * One-step rollback: the version published before the current one becomes current again,
   * as a new version number with the same content (published versions are never reopened).
   * The copy keeps the original author, so maker-checker still holds: its author cannot
   * be the one who restores it.
   */
  async restoreServiceVersion(serviceCode: string): Promise<{ versionId: string; versionNo: number; restoredFrom: number }> {
    const tx = currentTx();
    const { tenantId, userId } = ctx();
    const id = await this.serviceId(tx, tenantId, serviceCode);
    await tx.query(`SELECT 1 FROM app.service WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    const { rows } = await tx.query<{ id: string; version_no: number; status: string }>(
      `SELECT id, version_no, status FROM app.service_version WHERE tenant_id = $1 AND service_id = $2 AND status <> 'draft' ORDER BY version_no DESC LIMIT 2`,
      [tenantId, id],
    );
    if (rows[0]?.status !== 'published' || !rows[1]) throw conflict('nothing_to_roll_back', 'There is no earlier published version to go back to');
    const prev = rows[1];
    const v = await guardWrite(() =>
      tx.query<{ id: string; version_no: number }>(
        `INSERT INTO app.service_version (tenant_id, service_id, version_no, name, name_ar, description, category,
                                          form_version_id, approval_definition_version_id, default_priority, type_settings, created_by,
                                          description_ar, category_ar, keywords, number_prefix)
         SELECT tenant_id, service_id, $3, name, name_ar, description, category, form_version_id, approval_definition_version_id,
                default_priority, type_settings, created_by, description_ar, category_ar, keywords, number_prefix
           FROM app.service_version WHERE tenant_id = $1 AND id = $2
         RETURNING id, version_no`,
        [tenantId, prev.id, rows[0]!.version_no + 1],
      ),
    );
    const restored = v.rows[0]!;
    await publish(tx, 'service_version', 'service_id', id, restored.id, tenantId, userId);
    return { versionId: restored.id, versionNo: restored.version_no, restoredFrom: prev.version_no };
  }

  private async serviceId(tx: PoolClient, tenantId: string, serviceCode: string): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(`SELECT id FROM app.service WHERE tenant_id = $1 AND code = $2`, [tenantId, serviceCode]);
    if (!rows[0]) throw notFound('Service');
    return rows[0].id;
  }
}

export interface CatalogIssue {
  path: string;
  message: string;
}

export interface ServiceVersionAdmin {
  id: string;
  serviceId: string;
  code: string;
  sysClassName: string;
  active: boolean;
  versionNo: number;
  status: 'draft' | 'published' | 'retired';
  name: string;
  nameAr: string | null;
  description: string;
  descriptionAr: string | null;
  category: string;
  categoryAr: string | null;
  keywords: ServiceKeywords;
  formVersionId: string;
  approvalDefinitionVersionId: string | null;
  defaultPriority: number;
  numberPrefix: string | null;
  typeSettings: Record<string, unknown>;
  createdBy: string;
  publishedBy: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export interface FormVersionAdmin {
  id: string;
  formId: string;
  code: string;
  name: string;
  appCode: string | null;
  versionNo: number;
  status: 'draft' | 'published' | 'retired';
  /** The stored definition, exactly as authored (also what Git holds). */
  schema: unknown;
  createdBy: string;
  publishedBy: string | null;
  createdAt: string;
  publishedAt: string | null;
}

interface ServiceVersionAdminRow {
  id: string;
  service_id: string;
  code: string;
  sys_class_name: string;
  active: boolean;
  version_no: number;
  status: ServiceVersionAdmin['status'];
  name: string;
  name_ar: string | null;
  description: string;
  description_ar: string | null;
  category: string;
  category_ar: string | null;
  keywords: ServiceKeywords;
  form_version_id: string;
  approval_definition_version_id: string | null;
  default_priority: number;
  number_prefix: string | null;
  type_settings: Record<string, unknown>;
  created_by: string;
  published_by: string | null;
  created_at: Date;
  published_at: Date | null;
}

interface FormVersionAdminRow {
  id: string;
  form_id: string;
  code: string;
  name: string;
  app_code: string | null;
  version_no: number;
  status: FormVersionAdmin['status'];
  schema: unknown;
  created_by: string;
  published_by: string | null;
  created_at: Date;
  published_at: Date | null;
}

const SERVICE_ADMIN_SQL = `
  SELECT sv.id, sv.service_id, s.code, s.sys_class_name, s.active, sv.version_no, sv.status, sv.name, sv.name_ar, sv.description,
         sv.description_ar, sv.category, sv.category_ar, sv.keywords, sv.form_version_id, sv.approval_definition_version_id, sv.default_priority, sv.number_prefix, sv.type_settings,
         sv.created_by, sv.published_by, sv.created_at, sv.published_at
    FROM app.service_version sv JOIN app.service s ON s.tenant_id = sv.tenant_id AND s.id = sv.service_id`;

const FORM_ADMIN_SQL = `
  SELECT fv.id, fv.form_id, f.code, f.name, f.app_code, fv.version_no, fv.status, fv.schema, fv.created_by, fv.published_by, fv.created_at, fv.published_at
    FROM app.form_version fv JOIN app.form_definition f ON f.tenant_id = fv.tenant_id AND f.id = fv.form_id`;

function serviceAdmin(r: ServiceVersionAdminRow): ServiceVersionAdmin {
  return {
    id: r.id, serviceId: r.service_id, code: r.code, sysClassName: r.sys_class_name, active: r.active, versionNo: r.version_no, status: r.status,
    name: r.name, nameAr: r.name_ar, description: r.description, descriptionAr: r.description_ar, category: r.category, categoryAr: r.category_ar,
    keywords: { en: r.keywords?.en ?? [], ar: r.keywords?.ar ?? [] }, formVersionId: r.form_version_id,
    approvalDefinitionVersionId: r.approval_definition_version_id, defaultPriority: r.default_priority, numberPrefix: r.number_prefix, typeSettings: r.type_settings,
    createdBy: r.created_by, publishedBy: r.published_by, createdAt: r.created_at.toISOString(), publishedAt: r.published_at?.toISOString() ?? null,
  };
}

function formAdmin(r: FormVersionAdminRow): FormVersionAdmin {
  return {
    id: r.id, formId: r.form_id, code: r.code, name: r.name, appCode: r.app_code, versionNo: r.version_no, status: r.status, schema: r.schema,
    createdBy: r.created_by, publishedBy: r.published_by, createdAt: r.created_at.toISOString(), publishedAt: r.published_at?.toISOString() ?? null,
  };
}

/** $1 = locale. Arabic name when asked for and present, English otherwise. */
const LATEST_VISIBLE = `
  SELECT s.id AS service_id, s.code, s.sys_class_name, sv.id AS service_version_id, sv.version_no,
         CASE WHEN $1 = 'ar' AND sv.category_ar IS NOT NULL THEN sv.category_ar ELSE sv.category END AS category,
         CASE WHEN $1 = 'ar' AND sv.description_ar IS NOT NULL THEN sv.description_ar ELSE sv.description END AS description,
         CASE WHEN $1 = 'ar' AND sv.name_ar IS NOT NULL THEN sv.name_ar ELSE sv.name END AS display_name,
         sv.name, sv.name_ar, sv.keywords, sv.form_version_id, sv.approval_definition_version_id, sv.default_priority, sv.number_prefix, sv.type_settings, fv.schema,
         m.app_code AS module_code, CASE WHEN $1 = 'ar' AND m.name_ar IS NOT NULL THEN m.name_ar ELSE m.name END AS module_name
    FROM app.service s
    LEFT JOIN LATERAL (
      SELECT c.app_code, a.name, a.name_ar FROM app.class_registry c JOIN app.app_registry a ON a.code = c.app_code
       WHERE c.sys_class_name = s.sys_class_name) m ON true
    JOIN LATERAL (
      SELECT * FROM app.service_version v
       WHERE v.tenant_id = s.tenant_id AND v.service_id = s.id AND v.status = 'published'
       ORDER BY v.version_no DESC LIMIT 1) sv ON true
    JOIN app.form_version fv ON fv.tenant_id = sv.tenant_id AND fv.id = sv.form_version_id
   WHERE s.tenant_id = (SELECT app.ctx_tenant()) AND ${VISIBLE_SERVICE_SQL}`;

interface ServiceRow {
  service_id: string;
  code: string;
  sys_class_name: string;
  service_version_id: string;
  version_no: number;
  category: string;
  description: string;
  display_name: string;
  form_version_id: string;
  approval_definition_version_id: string | null;
  default_priority: number;
  number_prefix?: string | null;
  type_settings?: Record<string, unknown>;
  schema: unknown;
  status?: string;
  module_code?: string | null;
  module_name?: string | null;
  keywords?: Partial<ServiceKeywords>;
}

function item(r: ServiceRow): CatalogItem {
  return {
    code: r.code,
    serviceVersionId: r.service_version_id,
    versionNo: r.version_no,
    name: r.display_name,
    category: r.category,
    description: r.description,
    sysClassName: r.sys_class_name,
    ...(r.module_code ? { module: { code: r.module_code, name: r.module_name ?? r.module_code } } : {}),
    ...(r.keywords ? { keywords: [...(r.keywords.en ?? []), ...(r.keywords.ar ?? [])] } : {}),
  };
}

function withoutInternals(p: PublishedService): CatalogItem {
  return { code: p.code, serviceVersionId: p.serviceVersionId, versionNo: p.versionNo, name: p.name, category: p.category, description: p.description, sysClassName: p.sysClassName };
}

export const CATALOG_ADMIN = 'platform.catalog_admin';
/**
 * Who may write definitions: run-time catalog admins (platform admin API) and Studio
 * authors. The Studio checks a Studio author's exact app/service scope before calling.
 */
export const CATALOG_WRITERS = new Set([CATALOG_ADMIN, 'studio.admin', 'studio.designer', 'studio.publisher']);

/** Context of a catalog change: a signed-in catalog administrator (RLS enforces the same rule underneath). */
function ctx(): { tenantId: string; userId: string } {
  const c = currentDbContext();
  if (!c.userId) throw forbidden('user_required', 'Catalog changes need a signed-in user');
  if (!c.roles?.some((r) => CATALOG_WRITERS.has(r))) throw forbidden('catalog_admin_required', 'Only catalog administrators can change the catalog');
  return { tenantId: c.tenantId, userId: c.userId };
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw invalid('catalog_input_invalid', 'Catalog input is not valid', r.error.issues);
  return r.data;
}

/** Retires the current published version and publishes the new one, enforcing maker-checker. */
async function publish(tx: PoolClient, table: 'form_version' | 'service_version', parentCol: string, parentId: string, versionId: string, tenantId: string, userId: string): Promise<void> {
  try {
    await tx.query(
      `UPDATE app.${table} SET status = 'retired', retired_at = now() WHERE tenant_id = $1 AND ${parentCol} = $2 AND status = 'published'`,
      [tenantId, parentId],
    );
    const r = await tx.query(
      `UPDATE app.${table} SET status = 'published', published_at = now(), published_by = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`,
      [tenantId, versionId, userId],
    );
    if (r.rowCount !== 1) throw notFound('Draft version');
  } catch (e) {
    if (isPgError(e, '23514', `${table}_maker_checker_ck`)) throw forbidden('maker_checker', 'The author of a definition cannot publish it');
    if (isPgError(e, '42501')) throw forbidden('catalog_admin_required', 'Only catalog administrators can publish');
    throw e;
  }
}

async function guardWrite<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isPgError(e, '42501')) throw forbidden('catalog_admin_required', 'Only catalog administrators can change the catalog');
    if (isPgError(e, '23503')) throw invalid('catalog_reference_invalid', 'A referenced form, class, group, company or approval flow does not exist');
    throw e;
  }
}
