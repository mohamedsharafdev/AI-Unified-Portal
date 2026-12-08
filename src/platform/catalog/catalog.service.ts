import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApprovalService } from '../approval/public-api';
import { type FormSchema, RendererService, type ResolvedField } from '../renderer/public-api';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';

const code = z.string().regex(/^[a-z][a-z0-9_.-]{1,99}$/);

export const formVersionInput = z.object({ code, name: z.string().trim().min(1).max(200), schema: z.unknown() });

export const serviceVersionInput = z.object({
  code,
  sysClassName: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/),
  name: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).default(''),
  category: z.string().trim().min(1).max(100),
  formVersionId: z.uuid(),
  approvalDefinitionVersionId: z.uuid().optional(),
  defaultPriority: z.number().int().min(1).max(5).default(4),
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
}

export interface PublishedService extends CatalogItem {
  formVersionId: string;
  form: FormSchema;
  approvalDefinitionVersionId: string | null;
  defaultPriority: number;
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
  ) {}

  async createFormVersion(input: unknown): Promise<{ formId: string; versionId: string; versionNo: number }> {
    const { tenantId, userId } = ctx();
    const a = parse(formVersionInput, input);
    const check = this.renderer.validateSchema(a.schema);
    if (!check.schema) throw invalid('form_invalid', 'Form definition is not valid', check.issues);
    const tx = currentTx();
    return guardWrite(async () => {
      const f = await tx.query<{ id: string }>(
        `INSERT INTO app.form_definition (tenant_id, code, name) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [tenantId, a.code, a.name],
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
                                          form_version_id, approval_definition_version_id, default_priority, created_by)
         SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4, $5, $6, $7, $8, $9, $10
           FROM app.service_version WHERE tenant_id = $1 AND service_id = $2
         RETURNING id, version_no`,
        [tenantId, svc.id, a.name, a.nameAr ?? null, a.description, a.category, a.formVersionId, a.approvalDefinitionVersionId ?? null, a.defaultPriority, userId],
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
      ORDER BY sv.category, display_name, s.code`,
      [locale, category ?? null],
    );
    return rows.map(item);
  }

  /** One visible service with its form, resolved for display (defaults, visibility). */
  /**
   * A visible service with its form: the definition (the portal runs its show/hide and
   * required rules with the shared form runtime) and the fields resolved for an empty form.
   */
  async getVisible(serviceCode: string, locale: string): Promise<CatalogItem & { form: FormSchema; fields: ResolvedField[] }> {
    const p = await this.getPublished(serviceCode, locale);
    return { ...withoutInternals(p), form: p.form, fields: this.renderer.resolve(p.form, {}) };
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
    };
  }

  /**
   * A specific service version, published or retired, for a request that was
   * started from it (drafts and running requests keep their version).
   */
  async getVersion(serviceVersionId: string, locale = 'en'): Promise<PublishedService & { status: string }> {
    const { rows } = await currentTx().query<ServiceRow>(
      `SELECT s.code, s.sys_class_name, sv.id AS service_version_id, sv.version_no, sv.category, sv.description,
              CASE WHEN $2 = 'ar' AND sv.name_ar IS NOT NULL THEN sv.name_ar ELSE sv.name END AS display_name,
              sv.form_version_id, sv.approval_definition_version_id, sv.default_priority, sv.status, fv.schema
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
      status: r.status ?? 'published',
    };
  }

  /** Visible services whose name matches q (trigram, typo tolerant), best first. For global search. */
  async searchVisible(q: string, locale: string, limit: number): Promise<CatalogItem[]> {
    const { rows } = await currentTx().query<ServiceRow>(
      `SELECT * FROM (${LATEST_VISIBLE}) x
        WHERE x.name ILIKE '%' || $2 || '%' OR x.name_ar ILIKE '%' || $2 || '%'
           OR word_similarity($2, x.name) > 0.4 OR word_similarity($2, coalesce(x.name_ar, '')) > 0.4
        ORDER BY greatest(word_similarity($2, x.name), word_similarity($2, coalesce(x.name_ar, ''))) DESC, x.code
        LIMIT $3`,
      [locale, q.replace(/[\\%_]/g, (c) => `\\${c}`), limit],
    );
    return rows.map(item);
  }

  private async serviceId(tx: PoolClient, tenantId: string, serviceCode: string): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(`SELECT id FROM app.service WHERE tenant_id = $1 AND code = $2`, [tenantId, serviceCode]);
    if (!rows[0]) throw notFound('Service');
    return rows[0].id;
  }
}

/** $1 = locale. Arabic name when asked for and present, English otherwise. */
const LATEST_VISIBLE = `
  SELECT s.code, s.sys_class_name, sv.id AS service_version_id, sv.version_no, sv.category, sv.description,
         CASE WHEN $1 = 'ar' AND sv.name_ar IS NOT NULL THEN sv.name_ar ELSE sv.name END AS display_name,
         sv.name, sv.name_ar, sv.form_version_id, sv.approval_definition_version_id, sv.default_priority, fv.schema
    FROM app.service s
    JOIN LATERAL (
      SELECT * FROM app.service_version v
       WHERE v.tenant_id = s.tenant_id AND v.service_id = s.id AND v.status = 'published'
       ORDER BY v.version_no DESC LIMIT 1) sv ON true
    JOIN app.form_version fv ON fv.tenant_id = sv.tenant_id AND fv.id = sv.form_version_id
   WHERE s.tenant_id = (SELECT app.ctx_tenant()) AND ${VISIBLE_SERVICE_SQL}`;

interface ServiceRow {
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
  schema: unknown;
  status?: string;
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
  };
}

function withoutInternals(p: PublishedService): CatalogItem {
  return { code: p.code, serviceVersionId: p.serviceVersionId, versionNo: p.versionNo, name: p.name, category: p.category, description: p.description, sysClassName: p.sysClassName };
}

export const CATALOG_ADMIN = 'platform.catalog_admin';

/** Context of a catalog change: a signed-in catalog administrator (RLS enforces the same rule underneath). */
function ctx(): { tenantId: string; userId: string } {
  const c = currentDbContext();
  if (!c.userId) throw forbidden('user_required', 'Catalog changes need a signed-in user');
  if (!c.roles?.includes(CATALOG_ADMIN)) throw forbidden('catalog_admin_required', 'Only catalog administrators can change the catalog');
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
