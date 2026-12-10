import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ApprovalService } from '../approval/public-api';
import { CatalogService } from '../catalog/public-api';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { TaskTypeRegistry } from '../task/public-api';
import { detectLanguage, DocxError, readPlaceholders, renderDocx, type SignatureImage, type SignatureTable, type SignerRow } from './docx';
import { type FieldInfo, formatDate, formatTime, formatValue, type Locale, SOURCE_PATTERN, suggestMapping, SYSTEM_SOURCES } from './sources';

export const IMAGE_MAX_BYTES = 262_144;
export const DOCX_MAX_BYTES = 2_097_152;
export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

type ImageType = 'image/png' | 'image/jpeg';

/** The image type from the bytes themselves (never from the file name). */
export function sniffImage(data: Buffer): ImageType | null {
  if (data.length > 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  return null;
}

const locale = z.enum(['ar', 'en']);
const templateInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    nameAr: z.string().trim().min(1).max(120).optional(),
    locale: locale.optional(),
  })
  .strict();
const draftInput = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    nameAr: z.string().trim().max(120).optional(),
    locale: locale.optional(),
    mapping: z.record(z.string().max(64), z.string().regex(SOURCE_PATTERN, 'not a known source')).optional(),
    signatureTable: z.boolean().optional(),
    stamps: z.boolean().optional(),
  })
  .strict();
const fileName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((n) => !/[\\/\p{Cc}]/u.test(n), 'file name contains forbidden characters')
  .refine((n) => /\.docx$/i.test(n), 'the file must be a Word .docx file');

export interface TemplateVersionView {
  id: string;
  versionNo: number;
  status: 'draft' | 'published' | 'retired';
  locale: Locale;
  fileName: string;
  placeholders: string[];
  mapping: Record<string, string>;
  signatureTable: boolean;
  stamps: boolean;
  createdBy: string;
  createdAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
}

export interface TemplateView {
  id: string;
  serviceId: string;
  name: string;
  nameAr: string | null;
  locale: Locale;
  active: boolean;
  createdAt: string;
  published: TemplateVersionView | null;
  draft: TemplateVersionView | null;
}

export interface GeneratedDocumentView {
  id: string;
  taskId: string;
  status: 'ready' | 'failed';
  fileName: string;
  locale: Locale;
  sizeBytes: number | null;
  signers: SignerSnapshot[];
  error: string;
  createdAt: string;
}

export interface SignerSnapshot {
  userId: string;
  name: string;
  department: string;
  stage: string;
  onBehalfOf: string | null;
  signedAt: string;
  signature: boolean;
  stamp: boolean;
}

const LABELS: Record<Locale, SignatureTable['columns'] & { title: string; empty: string; onBehalf: string }> = {
  en: {
    title: 'Approvals and signatures',
    stage: 'Step',
    name: 'Name',
    department: 'Department',
    signature: 'Signature',
    stamp: 'Stamp',
    date: 'Date',
    time: 'Time',
    empty: 'Approved without an approval step',
    onBehalf: 'for',
  },
  ar: {
    title: 'الاعتمادات والتوقيعات',
    stage: 'المرحلة',
    name: 'الاسم',
    department: 'الإدارة',
    signature: 'التوقيع',
    stamp: 'الختم',
    date: 'التاريخ',
    time: 'الوقت',
    empty: 'اعتُمد الطلب دون مرحلة اعتماد',
    onBehalf: 'نيابة عن',
  },
};

interface VersionRow {
  id: string;
  template_id: string;
  version_no: number;
  status: 'draft' | 'published' | 'retired';
  locale: Locale;
  file_name: string;
  blob_id: string;
  placeholders: string[];
  mapping: Record<string, string>;
  signature_table: boolean;
  stamps: boolean;
  created_by: string;
  created_at: Date;
  published_by: string | null;
  published_at: Date | null;
}

interface TemplateRow {
  id: string;
  service_id: string;
  name: string;
  name_ar: string | null;
  locale: Locale;
  active: boolean;
  created_at: Date;
}

interface PersonRow {
  id: string;
  display_name: string;
  org_unit_id: string | null;
  unit_name: string | null;
  unit_name_ar: string | null;
}

/**
 * Documents: a shared platform area any module can use.
 *  - People keep their signature (Arabic and English); people admins keep department stamps.
 *  - The Studio attaches Word templates to a service and maps each {{placeholder}} to a form
 *    field or a fact about the request. A template version is published by someone other than
 *    its author, and frozen from then on.
 *  - When a request is approved the worker fills every active template of its service, appends a
 *    table of who approved (name, department, signature, stamp, date and time) and stores the
 *    document with the request. Whoever can see the request can download it; downloads are audited.
 */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly catalog: CatalogService,
    private readonly approvals: ApprovalService,
    private readonly types: TaskTypeRegistry,
  ) {}

  // ------------------------------------------------------------------ signatures

  async mySignatures(): Promise<{ locale: Locale; source: string; updatedAt: string }[]> {
    const { tenantId, userId } = this.user();
    const { rows } = await currentTx().query(
      `SELECT locale, source, updated_at FROM app.user_signature WHERE tenant_id = $1 AND user_id = $2 ORDER BY locale`,
      [tenantId, userId],
    );
    return rows.map((r) => ({ locale: r.locale, source: r.source, updatedAt: r.updated_at.toISOString() }));
  }

  async setMySignature(loc: unknown, source: unknown, data: Buffer): Promise<{ locale: Locale; source: string; updatedAt: string }[]> {
    const l = this.parse(locale, loc);
    const s = this.parse(z.enum(['drawn', 'uploaded']), source ?? 'uploaded');
    const type = this.image(data);
    const { tenantId, userId } = this.user();
    const blob = await this.putBlob(type, data);
    await currentTx().query(
      `INSERT INTO app.user_signature (tenant_id, user_id, locale, blob_id, source, updated_by) VALUES ($1, $2, $3, $4, $5, $2)
       ON CONFLICT (tenant_id, user_id, locale) DO UPDATE SET blob_id = EXCLUDED.blob_id, source = EXCLUDED.source, updated_by = EXCLUDED.updated_by`,
      [tenantId, userId, l, blob, s],
    );
    return this.mySignatures();
  }

  async removeMySignature(loc: unknown): Promise<void> {
    const { tenantId, userId } = this.user();
    await currentTx().query(`DELETE FROM app.user_signature WHERE tenant_id = $1 AND user_id = $2 AND locale = $3`, [tenantId, userId, this.parse(locale, loc)]);
  }

  async mySignatureImage(loc: unknown): Promise<SignatureImage> {
    const { tenantId, userId } = this.user();
    const img = await this.signatureOf(currentTx(), tenantId, userId, this.parse(locale, loc), false);
    if (!img) throw notFound('Signature');
    return img;
  }

  /** People admins: which signatures a person has (not the images). */
  async signaturesOf(userId: string): Promise<{ locale: Locale; source: string; updatedAt: string }[]> {
    this.parse(z.uuid(), userId);
    const { rows } = await currentTx().query(
      `SELECT locale, source, updated_at FROM app.user_signature WHERE tenant_id = (SELECT app.ctx_tenant()) AND user_id = $1 ORDER BY locale`,
      [userId],
    );
    return rows.map((r) => ({ locale: r.locale, source: r.source, updatedAt: r.updated_at.toISOString() }));
  }

  /** People admins: remove a signature someone should no longer use. */
  async removeSignatureOf(userId: string, loc: unknown): Promise<void> {
    this.parse(z.uuid(), userId);
    await this.requirePeopleAdmin();
    await currentTx().query(`DELETE FROM app.user_signature WHERE tenant_id = (SELECT app.ctx_tenant()) AND user_id = $1 AND locale = $2`, [
      userId,
      this.parse(locale, loc),
    ]);
  }

  // ------------------------------------------------------------------ stamps

  async stamps(): Promise<{ orgUnitId: string; source: string; updatedAt: string }[]> {
    await this.requirePeopleAdmin();
    const { rows } = await currentTx().query(
      `SELECT org_unit_id, source, updated_at FROM app.org_unit_stamp WHERE tenant_id = (SELECT app.ctx_tenant())`,
    );
    return rows.map((r) => ({ orgUnitId: r.org_unit_id, source: r.source, updatedAt: r.updated_at.toISOString() }));
  }

  async setStamp(unitId: string, source: unknown, data: Buffer): Promise<{ orgUnitId: string; source: string; updatedAt: string }[]> {
    this.parse(z.uuid(), unitId);
    const s = this.parse(z.enum(['generated', 'uploaded']), source ?? 'uploaded');
    await this.requirePeopleAdmin();
    const type = this.image(data);
    const { tenantId, userId } = this.user();
    const unit = await currentTx().query(`SELECT 1 FROM app.org_unit WHERE tenant_id = $1 AND id = $2`, [tenantId, unitId]);
    if (!unit.rowCount) throw notFound('Department');
    const blob = await this.putBlob(type, data);
    await currentTx().query(
      `INSERT INTO app.org_unit_stamp (tenant_id, org_unit_id, blob_id, source, updated_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, org_unit_id) DO UPDATE SET blob_id = EXCLUDED.blob_id, source = EXCLUDED.source, updated_by = EXCLUDED.updated_by`,
      [tenantId, unitId, blob, s, userId],
    );
    return this.stamps();
  }

  async removeStamp(unitId: string): Promise<void> {
    this.parse(z.uuid(), unitId);
    await this.requirePeopleAdmin();
    await currentTx().query(`DELETE FROM app.org_unit_stamp WHERE tenant_id = (SELECT app.ctx_tenant()) AND org_unit_id = $1`, [unitId]);
  }

  async stampImage(unitId: string): Promise<SignatureImage> {
    this.parse(z.uuid(), unitId);
    const img = await this.stampOf(currentTx(), currentDbContext().tenantId, unitId);
    if (!img) throw notFound('Stamp');
    return img;
  }

  // ------------------------------------------------------------------ templates (Studio)

  async templates(appCode: string, serviceCode: string): Promise<{ service: { id: string; code: string }; fields: FieldInfo[]; sources: readonly string[]; templates: TemplateView[] }> {
    const svc = await this.serviceInApp(appCode, serviceCode);
    await this.requireAny(appCode, serviceCode);
    const { rows } = await currentTx().query<TemplateRow>(
      `SELECT id, service_id, name, name_ar, locale, active, created_at FROM app.document_template
        WHERE tenant_id = (SELECT app.ctx_tenant()) AND service_id = $1 ORDER BY created_at, id`,
      [svc.id],
    );
    return { service: { id: svc.id, code: serviceCode }, fields: svc.fields, sources: SYSTEM_SOURCES, templates: await Promise.all(rows.map((r) => this.templateView(r))) };
  }

  async createTemplate(appCode: string, serviceCode: string, input: unknown): Promise<TemplateView> {
    const svc = await this.serviceInApp(appCode, serviceCode);
    await this.require('designer', appCode, serviceCode);
    const t = this.parse(templateInput, input);
    const { tenantId, userId } = this.user();
    const { rows } = await currentTx().query<TemplateRow>(
      `INSERT INTO app.document_template (tenant_id, service_id, name, name_ar, locale, created_by) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, service_id, name, name_ar, locale, active, created_at`,
      [tenantId, svc.id, t.name, t.nameAr ?? null, t.locale ?? 'ar', userId],
    );
    return this.templateView(rows[0]!);
  }

  async template(id: string): Promise<TemplateView & { appCode: string; serviceCode: string; fields: FieldInfo[]; sources: readonly string[]; history: TemplateVersionView[] }> {
    const { row, appCode, serviceCode } = await this.templateScope(id);
    await this.requireAny(appCode, serviceCode);
    const svc = await this.serviceInApp(appCode, serviceCode);
    const { rows } = await currentTx().query<VersionRow>(
      `SELECT * FROM app.document_template_version WHERE tenant_id = (SELECT app.ctx_tenant()) AND template_id = $1 ORDER BY version_no DESC`,
      [id],
    );
    return { ...(await this.templateView(row)), appCode, serviceCode, fields: svc.fields, sources: SYSTEM_SOURCES, history: rows.map(versionView) };
  }

  /** The Word file of the draft (a new draft when there is none). The mapping carries over; new placeholders get a suggestion. */
  async uploadDraft(id: string, name: unknown, data: Buffer, loc?: unknown): Promise<TemplateView> {
    const { appCode, serviceCode } = await this.templateScope(id);
    await this.require('designer', appCode, serviceCode);
    const file = this.parse(fileName, name);
    if (data.length === 0) throw invalid('docx_empty', 'Choose a Word file');
    if (data.length > DOCX_MAX_BYTES) throw invalid('docx_too_large', 'The Word file must be 2 MB or smaller');
    let placeholders: string[];
    try {
      placeholders = readPlaceholders(data);
    } catch (e) {
      if (e instanceof DocxError) throw invalid(e.code, e.message);
      throw e;
    }
    const svc = await this.serviceInApp(appCode, serviceCode);
    const { tenantId, userId } = this.user();
    const tx = currentTx();
    const versions = await tx.query<VersionRow>(
      `SELECT * FROM app.document_template_version WHERE tenant_id = $1 AND template_id = $2 ORDER BY version_no DESC FOR UPDATE`,
      [tenantId, id],
    );
    const draft = versions.rows.find((v) => v.status === 'draft');
    const base = draft ?? versions.rows.find((v) => v.status === 'published') ?? versions.rows[0];
    const mapping = suggestMapping(placeholders, svc.fields, base?.mapping ?? {});
    const blob = await this.putBlob(DOCX_TYPE, data);
    if (draft) {
      await tx.query(
        `UPDATE app.document_template_version SET file_name = $3, blob_id = $4, placeholders = $5, mapping = $6, created_by = $7,
                locale = coalesce($8, locale)
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, draft.id, file, blob, placeholders, JSON.stringify(mapping), userId, loc ? this.parse(locale, loc) : null],
      );
    } else {
      // The first file decides the language (from its own text); later versions keep the last one's.
      const startLocale = loc ? this.parse(locale, loc) : (base?.locale ?? detectLanguage(data));
      await tx.query(
        `INSERT INTO app.document_template_version (tenant_id, template_id, version_no, locale, file_name, blob_id, placeholders, mapping,
                                                    signature_table, stamps, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [tenantId, id, (versions.rows[0]?.version_no ?? 0) + 1, startLocale, file, blob, placeholders, JSON.stringify(mapping), base?.signature_table ?? true, base?.stamps ?? true, userId],
      );
    }
    return this.template(id);
  }

  /** A new draft from the published version (same Word file), to change the mapping or options. */
  async startDraft(id: string): Promise<TemplateView> {
    const { appCode, serviceCode } = await this.templateScope(id);
    await this.require('designer', appCode, serviceCode);
    const { tenantId, userId } = this.user();
    const tx = currentTx();
    const versions = await tx.query<VersionRow>(
      `SELECT * FROM app.document_template_version WHERE tenant_id = $1 AND template_id = $2 ORDER BY version_no DESC FOR UPDATE`,
      [tenantId, id],
    );
    if (versions.rows.some((v) => v.status === 'draft')) return this.template(id);
    const p = versions.rows.find((v) => v.status === 'published');
    if (!p) throw conflict('template_no_file', 'Upload the Word file first');
    await tx.query(
      `INSERT INTO app.document_template_version (tenant_id, template_id, version_no, locale, file_name, blob_id, placeholders, mapping,
                                                  signature_table, stamps, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [tenantId, id, versions.rows[0]!.version_no + 1, p.locale, p.file_name, p.blob_id, p.placeholders, JSON.stringify(p.mapping), p.signature_table, p.stamps, userId],
    );
    return this.template(id);
  }

  async updateDraft(id: string, input: unknown): Promise<TemplateView> {
    const { appCode, serviceCode } = await this.templateScope(id);
    await this.require('designer', appCode, serviceCode);
    const d = this.parse(draftInput, input);
    const { tenantId, userId } = this.user();
    const tx = currentTx();
    if (d.name !== undefined || d.nameAr !== undefined) {
      await tx.query(
        `UPDATE app.document_template SET name = coalesce($3, name), name_ar = CASE WHEN $4::text IS NULL THEN name_ar ELSE nullif($4, '') END
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, id, d.name ?? null, d.nameAr ?? null],
      );
    }
    if (d.mapping || d.locale || d.signatureTable !== undefined || d.stamps !== undefined) {
      const draft = await this.draftOf(id);
      if (!draft) throw conflict('template_no_draft', 'Upload the Word file first');
      if (d.mapping) {
        const fields = new Set((await this.serviceInApp(appCode, serviceCode)).fields.map((f) => f.key));
        for (const [p, src] of Object.entries(d.mapping)) {
          if (!draft.placeholders.includes(p)) throw invalid('template_unknown_placeholder', `{{${p}}} is not in the Word file`);
          if (src.startsWith('field:') && !fields.has(src.slice(6))) throw invalid('template_unknown_field', `The form has no field '${src.slice(6)}'`);
          if (/^(request|requester)\./.test(src) && !(SYSTEM_SOURCES as readonly string[]).includes(src)) throw invalid('template_unknown_source', `Unknown source '${src}'`);
        }
      }
      await tx.query(
        `UPDATE app.document_template_version
            SET mapping = coalesce($3, mapping), locale = coalesce($4, locale), signature_table = coalesce($5, signature_table),
                stamps = coalesce($6, stamps), created_by = $7
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, draft.id, d.mapping ? JSON.stringify({ ...draft.mapping, ...d.mapping }) : null, d.locale ?? null, d.signatureTable ?? null, d.stamps ?? null, userId],
      );
    }
    return this.template(id);
  }

  async discardDraft(id: string): Promise<TemplateView> {
    const { appCode, serviceCode } = await this.templateScope(id);
    await this.require('designer', appCode, serviceCode);
    await currentTx().query(`DELETE FROM app.document_template_version WHERE tenant_id = (SELECT app.ctx_tenant()) AND template_id = $1 AND status = 'draft'`, [id]);
    return this.template(id);
  }

  /** Publishes the draft (someone other than its author), retiring the version it replaces. */
  async publish(id: string): Promise<TemplateView> {
    const { appCode, serviceCode } = await this.templateScope(id);
    await this.require('publisher', appCode, serviceCode);
    const draft = await this.draftOf(id);
    if (!draft) throw conflict('template_no_draft', 'There is no draft to publish');
    const { tenantId, userId } = this.user();
    if (draft.created_by === userId) throw forbidden('maker_checker', 'Someone other than the author must publish this template');
    const missing = draft.placeholders.filter((p) => draft.mapping[p] === undefined);
    if (missing.length) throw invalid('template_unmapped', `Choose what fills ${missing.map((p) => `{{${p}}}`).join(', ')}`);
    const tx = currentTx();
    await tx.query(`UPDATE app.document_template_version SET status = 'retired' WHERE tenant_id = $1 AND template_id = $2 AND status = 'published'`, [tenantId, id]);
    try {
      await tx.query(
        `UPDATE app.document_template_version SET status = 'published', published_by = $3, published_at = now() WHERE tenant_id = $1 AND id = $2`,
        [tenantId, draft.id, userId],
      );
    } catch (e) {
      if (isPgError(e, '23514', 'document_template_version_maker_checker_ck')) throw forbidden('maker_checker', 'Someone other than the author must publish this template');
      throw e;
    }
    return this.template(id);
  }

  async setActive(id: string, active: unknown): Promise<TemplateView> {
    const { appCode, serviceCode } = await this.templateScope(id);
    await this.require('publisher', appCode, serviceCode);
    await currentTx().query(`UPDATE app.document_template SET active = $2 WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1`, [id, this.parse(z.boolean(), active)]);
    return this.template(id);
  }

  async versionFile(versionId: string): Promise<{ fileName: string; data: Buffer }> {
    const v = await this.versionScope(versionId);
    await this.requireAny(v.appCode, v.serviceCode);
    return { fileName: v.row.file_name, data: await this.blob(currentTx(), v.row.blob_id) };
  }

  /**
   * The template filled with sample answers and the caller as the approver (their own signature
   * and, for people admins, their department's stamp), so the designer sees the result before publishing.
   */
  async sample(versionId: string): Promise<{ fileName: string; data: Buffer }> {
    const v = await this.versionScope(versionId);
    await this.requireAny(v.appCode, v.serviceCode);
    const svc = await this.serviceInApp(v.appCode, v.serviceCode);
    const { tenantId, userId } = this.user();
    const tx = currentTx();
    const l = v.row.locale;
    const tz = await this.timeZone(tx, tenantId);
    const me = (await this.people(tx, tenantId, [userId])).get(userId);
    const now = new Date();
    const sample = (f: FieldInfo): string => {
      switch (f.type) {
        case 'number':
          return formatValue(f, 1250, l, tz, {});
        case 'date':
          return formatDate(now, l, tz);
        case 'boolean':
          return formatValue(f, true, l, tz, {});
        case 'select':
        case 'multiselect':
          return f.options?.[0] ? formatValue(f, f.options[0].value, l, tz, {}) : '';
        case 'user':
          return me?.display_name ?? '';
        default:
          return `«${(l === 'ar' && f.label.ar) || f.label.en}»`;
      }
    };
    const facts = await this.facts(tx, tenantId, {
      number: 'REQ-000123',
      title: (l === 'ar' && svc.nameAr) || svc.name,
      service: (l === 'ar' && svc.nameAr) || svc.name,
      submittedAt: now,
      approvedAt: now,
      requesterId: userId,
      locale: l,
      timeZone: tz,
    });
    const values: Record<string, string> = {};
    for (const p of v.row.placeholders) {
      const src = v.row.mapping[p] ?? '';
      const f = src.startsWith('field:') ? svc.fields.find((x) => x.key === src.slice(6)) : undefined;
      values[p] = f ? sample(f) : this.sourceValue(src, facts);
    }
    const rows: SignerRow[] = me
      ? [
          {
            stage: l === 'ar' ? 'المدير المباشر' : 'Line manager',
            name: me.display_name,
            department: this.unitName(me, l),
            date: formatDate(now, l, tz),
            time: formatTime(now, l, tz),
            signature: await this.signatureOf(tx, tenantId, userId, l, true),
            stamp: v.row.stamps && me.org_unit_id ? await this.stampOf(tx, tenantId, me.org_unit_id) : null,
          },
        ]
      : [];
    const data = renderDocx(await this.blob(tx, v.row.blob_id), values, v.row.signature_table ? this.table(l, v.row.stamps, rows) : undefined);
    return { fileName: `${v.row.file_name.replace(/\.docx$/i, '')} (${l === 'ar' ? 'نموذج' : 'sample'}).docx`, data: Buffer.from(data) };
  }

  // ------------------------------------------------------------------ generated documents

  /** Documents of a request the caller can see. */
  async forTask(taskId: string): Promise<GeneratedDocumentView[]> {
    this.parse(z.uuid(), taskId);
    const { rows } = await currentTx().query(
      `SELECT g.id, g.task_id, g.status, g.file_name, g.locale, g.signers, g.error, g.created_at, b.size_bytes
         FROM app.generated_document g
         LEFT JOIN app.document_blob b ON b.tenant_id = g.tenant_id AND b.id = g.blob_id
        WHERE g.tenant_id = (SELECT app.ctx_tenant()) AND g.task_id = $1
        ORDER BY g.created_at, g.id`,
      [taskId],
    );
    return rows.map((r) => ({
      id: r.id,
      taskId: r.task_id,
      status: r.status,
      fileName: r.file_name,
      locale: r.locale,
      sizeBytes: r.size_bytes ?? null,
      signers: r.signers,
      error: r.error,
      createdAt: r.created_at.toISOString(),
    }));
  }

  /** The file of a generated document; the read is audited. */
  async download(id: string): Promise<{ fileName: string; data: Buffer }> {
    this.parse(z.uuid(), id);
    const tx = currentTx();
    const { tenantId } = this.user();
    const { rows } = await tx.query(`SELECT file_name, blob_id, status FROM app.generated_document WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    const r = rows[0];
    if (!r) throw notFound('Document');
    if (r.status !== 'ready') throw conflict('document_failed', 'This document could not be made');
    await tx.query(`SELECT app.audit_read('app.generated_document', jsonb_build_object('tenant_id', $1::uuid, 'id', $2::uuid))`, [tenantId, id]);
    return { fileName: r.file_name, data: await this.blob(tx, r.blob_id) };
  }

  /**
   * Worker: makes the documents of an approved request, one per active template of its service.
   * Idempotent (one document per request and template version). A template that cannot be filled
   * leaves a 'failed' document with the reason, and does not stop the others.
   */
  async generateForTask(taskId: string): Promise<number> {
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const t = await tx.query<{ number: string | null; sys_class_name: string; opened_by: string; short_description: string; created_at: Date }>(
      `SELECT number, sys_class_name, opened_by, short_description, created_at FROM app.task WHERE tenant_id = $1 AND id = $2`,
      [tenantId, taskId],
    );
    const task = t.rows[0];
    if (!task) return 0;
    const handler = this.types.get(task.sys_class_name);
    const request = handler ? await handler.loadRequest(tx, { tenantId, taskId }) : null;
    if (!request) return 0;
    const svcEn = await this.catalog.getVersion(request.serviceVersionId, 'en');
    const templates = await tx.query<VersionRow & { name: string; name_ar: string | null }>(
      `SELECT v.*, t.name, t.name_ar
         FROM app.document_template t
         JOIN app.document_template_version v ON v.tenant_id = t.tenant_id AND v.template_id = t.id AND v.status = 'published'
        WHERE t.tenant_id = $1 AND t.service_id = $2 AND t.active
          AND NOT EXISTS (SELECT 1 FROM app.generated_document g WHERE g.tenant_id = v.tenant_id AND g.task_id = $3 AND g.template_version_id = v.id)
        ORDER BY t.created_at, t.id`,
      [tenantId, svcEn.serviceId, taskId],
    );
    if (!templates.rows.length) return 0;
    const tz = await this.timeZone(tx, tenantId);
    const fields = fieldInfos(svcEn.form.fields);
    const approval = await this.approvals.forTask(taskId);
    const signed = signersOf(approval);
    const people = await this.people(tx, tenantId, [
      task.opened_by,
      ...signed.flatMap((s) => [s.actorId, ...(s.onBehalfOf ? [s.onBehalfOf] : [])]),
      ...fields.filter((f) => f.type === 'user').map((f) => String(request.formData[f.key] ?? '')).filter((id) => /^[0-9a-f-]{36}$/.test(id)),
    ]);
    const names = Object.fromEntries([...people].map(([id, p]) => [id, p.display_name]));
    const approvedAt = signed.at(-1)?.at ?? new Date();
    let made = 0;
    for (const v of templates.rows) {
      const l = v.locale;
      const svc = l === 'en' ? svcEn : await this.catalog.getVersion(request.serviceVersionId, l);
      const title = (l === 'ar' && v.name_ar) || v.name;
      const file = `${safeName(title)}${task.number ? ` ${task.number}` : ''}.docx`;
      await tx.query('SAVEPOINT generate_document');
      try {
        const facts = await this.facts(tx, tenantId, {
          number: task.number ?? '',
          title: task.short_description,
          service: svc.name,
          submittedAt: task.created_at,
          approvedAt,
          requesterId: task.opened_by,
          locale: l,
          timeZone: tz,
        });
        const values: Record<string, string> = {};
        for (const p of v.placeholders) {
          const src = v.mapping[p] ?? '';
          values[p] = src.startsWith('field:')
            ? formatValue(
                fields.find((f) => f.key === src.slice(6)),
                request.formData[src.slice(6)],
                l,
                tz,
                names,
              )
            : this.sourceValue(src, facts);
        }
        const snapshots: SignerSnapshot[] = [];
        const rows: SignerRow[] = [];
        for (const s of signed) {
          const who = people.get(s.actorId);
          const behalf = s.onBehalfOf ? people.get(s.onBehalfOf) : undefined;
          const signature = await this.signatureOf(tx, tenantId, s.actorId, l, true);
          const stamp = v.stamps && who?.org_unit_id ? await this.stampOf(tx, tenantId, who.org_unit_id) : null;
          const name = who?.display_name ?? '';
          const department = who ? this.unitName(who, l) : '';
          rows.push({
            stage: s.stage(l),
            name: behalf ? `${name} (${LABELS[l].onBehalf} ${behalf.display_name})` : name,
            department,
            date: formatDate(s.at, l, tz),
            time: formatTime(s.at, l, tz),
            signature,
            stamp,
          });
          snapshots.push({
            userId: s.actorId,
            name,
            department,
            stage: s.stage(l),
            onBehalfOf: s.onBehalfOf,
            signedAt: s.at.toISOString(),
            signature: !!signature,
            stamp: !!stamp,
          });
        }
        const data = Buffer.from(renderDocx(await this.blob(tx, v.blob_id), values, v.signature_table ? this.table(l, v.stamps, rows) : undefined));
        if (data.length > 10 * 1024 * 1024) throw new DocxError('docx_too_large', 'The document is larger than 10 MB');
        const blob = await this.putBlob(DOCX_TYPE, data, null);
        await tx.query(
          `INSERT INTO app.generated_document (tenant_id, task_id, template_version_id, status, blob_id, file_name, locale, signers)
           VALUES ($1, $2, $3, 'ready', $4, $5, $6, $7) ON CONFLICT (tenant_id, task_id, template_version_id) DO NOTHING`,
          [tenantId, taskId, v.id, blob, file, l, JSON.stringify(snapshots)],
        );
        await tx.query('RELEASE SAVEPOINT generate_document');
        made += 1;
      } catch (e) {
        await tx.query('ROLLBACK TO SAVEPOINT generate_document');
        if (!(e instanceof DocxError)) this.logger.warn(`document for task ${taskId} (template version ${v.id}) failed: ${(e as Error).message}`);
        await tx.query(
          `INSERT INTO app.generated_document (tenant_id, task_id, template_version_id, status, file_name, locale, error)
           VALUES ($1, $2, $3, 'failed', $4, $5, $6) ON CONFLICT (tenant_id, task_id, template_version_id) DO NOTHING`,
          [tenantId, taskId, v.id, file, l, (e as Error).message.slice(0, 500)],
        );
      }
    }
    return made;
  }

  // ------------------------------------------------------------------ helpers

  private table(l: Locale, stamps: boolean, rows: SignerRow[]): SignatureTable {
    const t = LABELS[l];
    const columns = { stage: t.stage, name: t.name, department: t.department, signature: t.signature, stamp: t.stamp, date: t.date, time: t.time };
    return { rtl: l === 'ar', title: t.title, columns, withStamps: stamps, rows, empty: t.empty };
  }

  private sourceValue(src: string, facts: Record<string, string>): string {
    if (src.startsWith('text:')) return src.slice(5);
    return facts[src] ?? '';
  }

  private async facts(
    tx: PoolClient,
    tenantId: string,
    r: { number: string; title: string; service: string; submittedAt: Date; approvedAt: Date; requesterId: string; locale: Locale; timeZone: string },
  ): Promise<Record<string, string>> {
    const prefill = await this.catalog.prefillFor(r.requesterId);
    const requester = (await this.people(tx, tenantId, [r.requesterId])).get(r.requesterId);
    return {
      'request.number': r.number,
      'request.title': r.title,
      'request.service': r.service,
      'request.submittedDate': formatDate(r.submittedAt, r.locale, r.timeZone),
      'request.approvedDate': formatDate(r.approvedAt, r.locale, r.timeZone),
      'requester.displayName': prefill['requester.displayName'] ?? '',
      'requester.email': prefill['requester.email'] ?? '',
      'requester.employeeId': prefill['requester.employeeId'] ?? '',
      'requester.jobTitle': prefill['requester.jobTitle'] ?? '',
      'requester.branch': prefill['requester.branch'] ?? '',
      // The department from the organisation tree (in the template's language), else the directory's text.
      'requester.department': (requester && this.unitName(requester, r.locale)) || (prefill['requester.department'] ?? ''),
      today: formatDate(new Date(), r.locale, r.timeZone),
    };
  }

  private unitName(p: PersonRow, l: Locale): string {
    return (l === 'ar' && p.unit_name_ar) || p.unit_name || '';
  }

  private async people(tx: PoolClient, tenantId: string, ids: string[]): Promise<Map<string, PersonRow>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return new Map();
    const { rows } = await tx.query<PersonRow>(
      `SELECT u.id, u.display_name, u.org_unit_id, o.name AS unit_name, o.name_ar AS unit_name_ar
         FROM app.app_user u LEFT JOIN app.org_unit o ON o.tenant_id = u.tenant_id AND o.id = u.org_unit_id
        WHERE u.tenant_id = $1 AND u.id = ANY ($2::uuid[])`,
      [tenantId, unique],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** A person's signature in the language asked for; with fallback, the other language when that one is missing. */
  private async signatureOf(tx: PoolClient, tenantId: string, userId: string, l: Locale, fallback: boolean): Promise<SignatureImage | null> {
    const { rows } = await tx.query<{ content_type: ImageType; data: Buffer }>(
      `SELECT b.content_type, b.data FROM app.user_signature s JOIN app.document_blob b ON b.tenant_id = s.tenant_id AND b.id = s.blob_id
        WHERE s.tenant_id = $1 AND s.user_id = $2 AND ($4 OR s.locale = $3)
        ORDER BY (s.locale = $3) DESC LIMIT 1`,
      [tenantId, userId, l, fallback],
    );
    return rows[0] ? { contentType: rows[0].content_type, data: rows[0].data } : null;
  }

  private async stampOf(tx: PoolClient, tenantId: string, unitId: string): Promise<SignatureImage | null> {
    const { rows } = await tx.query<{ content_type: ImageType; data: Buffer }>(
      `SELECT b.content_type, b.data FROM app.org_unit_stamp s JOIN app.document_blob b ON b.tenant_id = s.tenant_id AND b.id = s.blob_id
        WHERE s.tenant_id = $1 AND s.org_unit_id = $2`,
      [tenantId, unitId],
    );
    return rows[0] ? { contentType: rows[0].content_type, data: rows[0].data } : null;
  }

  private async blob(tx: PoolClient, id: string): Promise<Buffer> {
    const { rows } = await tx.query<{ data: Buffer }>(`SELECT data FROM app.document_blob WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1`, [id]);
    if (!rows[0]) throw notFound('File');
    return rows[0].data;
  }

  private async putBlob(type: string, data: Buffer | Uint8Array, createdBy: string | null = this.user().userId): Promise<string> {
    const { rows } = await currentTx().query<{ id: string }>(
      `INSERT INTO app.document_blob (tenant_id, content_type, sha256, size_bytes, data, created_by)
       VALUES ((SELECT app.ctx_tenant()), $1, $2, $3, $4, $5) RETURNING id`,
      [type, createHash('sha256').update(data).digest('hex'), data.length, Buffer.from(data), createdBy],
    );
    return rows[0]!.id;
  }

  private async timeZone(tx: PoolClient, tenantId: string): Promise<string> {
    const { rows } = await tx.query<{ tz: string }>(`SELECT app.tenant_timezone($1) AS tz`, [tenantId]);
    return rows[0]?.tz ?? 'UTC';
  }

  private image(data: Buffer): ImageType {
    if (data.length === 0) throw invalid('image_empty', 'Choose an image');
    if (data.length > IMAGE_MAX_BYTES) throw invalid('image_too_large', 'The image must be 256 KB or smaller');
    const type = sniffImage(data);
    if (!type) throw invalid('image_type', 'The image must be a PNG or JPEG file');
    return type;
  }

  private async serviceInApp(appCode: string, serviceCode: string): Promise<{ id: string; name: string; nameAr: string | null; fields: FieldInfo[] }> {
    const classes = await currentTx().query<{ sys_class_name: string }>(`SELECT sys_class_name FROM app.class_registry WHERE app_code = $1`, [appCode]);
    const versions = await this.catalog.listServiceVersions({ code: serviceCode, sysClassNames: classes.rows.map((r) => r.sys_class_name) });
    const v = versions.find((x) => x.status === 'published') ?? versions[0];
    if (!v) throw notFound('Service');
    const form = await this.catalog.getFormVersionAdmin(v.formVersionId);
    const schema = form?.schema as { fields?: unknown[] } | undefined;
    return { id: v.serviceId, name: v.name, nameAr: v.nameAr, fields: fieldInfos(schema?.fields ?? []) };
  }

  private async templateScope(id: string): Promise<{ row: TemplateRow; appCode: string; serviceCode: string }> {
    this.parse(z.uuid(), id);
    const { rows } = await currentTx().query<TemplateRow>(
      `SELECT id, service_id, name, name_ar, locale, active, created_at FROM app.document_template WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) throw notFound('Template');
    const ref = await this.catalog.serviceRef(row.service_id);
    if (!ref) throw notFound('Service');
    const owner = await currentTx().query<{ app_code: string }>(`SELECT app_code FROM app.class_registry WHERE sys_class_name = $1`, [ref.sysClassName]);
    return { row, appCode: owner.rows[0]?.app_code ?? '', serviceCode: ref.code };
  }

  private async versionScope(versionId: string): Promise<{ row: VersionRow; appCode: string; serviceCode: string }> {
    this.parse(z.uuid(), versionId);
    const { rows } = await currentTx().query<VersionRow>(`SELECT * FROM app.document_template_version WHERE tenant_id = (SELECT app.ctx_tenant()) AND id = $1`, [versionId]);
    if (!rows[0]) throw notFound('Template version');
    const s = await this.templateScope(rows[0].template_id);
    return { row: rows[0], appCode: s.appCode, serviceCode: s.serviceCode };
  }

  private async draftOf(templateId: string): Promise<VersionRow | null> {
    const { rows } = await currentTx().query<VersionRow>(
      `SELECT * FROM app.document_template_version WHERE tenant_id = (SELECT app.ctx_tenant()) AND template_id = $1 AND status = 'draft' FOR UPDATE`,
      [templateId],
    );
    return rows[0] ?? null;
  }

  private async templateView(r: TemplateRow): Promise<TemplateView> {
    const { rows } = await currentTx().query<VersionRow>(
      `SELECT * FROM app.document_template_version WHERE tenant_id = (SELECT app.ctx_tenant()) AND template_id = $1 AND status IN ('draft', 'published')`,
      [r.id],
    );
    const p = rows.find((v) => v.status === 'published');
    const d = rows.find((v) => v.status === 'draft');
    return {
      id: r.id,
      serviceId: r.service_id,
      name: r.name,
      nameAr: r.name_ar,
      locale: r.locale,
      active: r.active,
      createdAt: r.created_at.toISOString(),
      published: p ? versionView(p) : null,
      draft: d ? versionView(d) : null,
    };
  }

  private async has(role: string, app: string | null, service: string | null): Promise<boolean> {
    const { rows } = await currentTx().query<{ ok: boolean }>(`SELECT app.studio_has_role($1, $2, $3) AS ok`, [role, app, service]);
    return rows[0]?.ok === true;
  }

  private async require(role: 'designer' | 'publisher', app: string, service: string): Promise<void> {
    if (!(await this.has(role, app, service))) throw forbidden('studio_forbidden', `You need the ${role} role for this service`);
  }

  private async requireAny(app: string, service: string): Promise<void> {
    for (const r of ['designer', 'publisher', 'auditor']) if (await this.has(r, app, service)) return;
    throw forbidden('studio_forbidden', 'You have no Studio role for this service');
  }

  private async requirePeopleAdmin(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>(`SELECT app.ctx_is_people_admin() AS ok`);
    if (!rows[0]?.ok) throw forbidden('people_admin_only', 'Only Studio admins can change department stamps');
  }

  private user(): { tenantId: string; userId: string } {
    const { tenantId, userId } = currentDbContext();
    if (!userId) throw forbidden('no_user', 'Sign in first');
    return { tenantId, userId };
  }

  private parse<S extends z.ZodType>(schema: S, v: unknown): z.infer<S> {
    const r = schema.safeParse(v);
    if (!r.success) throw invalid('invalid_input', 'The request is not valid', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    return r.data;
  }
}

function versionView(v: VersionRow): TemplateVersionView {
  return {
    id: v.id,
    versionNo: v.version_no,
    status: v.status,
    locale: v.locale,
    fileName: v.file_name,
    placeholders: v.placeholders,
    mapping: v.mapping,
    signatureTable: v.signature_table,
    stamps: v.stamps,
    createdBy: v.created_by,
    createdAt: v.created_at.toISOString(),
    publishedBy: v.published_by,
    publishedAt: v.published_at?.toISOString() ?? null,
  };
}

function fieldInfos(fields: unknown[]): FieldInfo[] {
  return fields
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { key?: unknown }).key === 'string')
    .map((f) => ({
      key: f.key as string,
      type: String(f.type ?? 'text'),
      label: (f.label as FieldInfo['label']) ?? { en: f.key as string },
      // Stored definitions carry options on the field; validated ones under config.
      ...optionsOf(f),
    }));
}

function optionsOf(f: Record<string, unknown>): { options?: FieldInfo['options'] } {
  const o = Array.isArray(f.options) ? f.options : (f.config as { options?: unknown } | undefined)?.options;
  return Array.isArray(o) ? { options: o as FieldInfo['options'] } : {};
}

const safeName = (s: string) => s.replace(/[\\/\p{Cc}:*?"<>|]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'document';

interface Signed {
  actorId: string;
  onBehalfOf: string | null;
  at: Date;
  stage: (l: Locale) => string;
}

/** Who approved, in order: the approving decision of each stage of the last round (earlier rounds were returned). */
function signersOf(a: Awaited<ReturnType<ApprovalService['forTask']>>): Signed[] {
  if (!a) return [];
  const lastRound = Math.max(0, ...a.steps.map((s) => s.round));
  const out: Signed[] = [];
  for (const step of a.steps.filter((s) => s.round === lastRound && s.state === 'approved')) {
    const stage = a.instance.stages.find((s) => s.key === step.stage_key);
    for (const d of a.decisions.filter((x) => x.step_id === step.id && x.decision === 'approve')) {
      out.push({
        actorId: d.actor_id,
        onBehalfOf: d.on_behalf_of,
        at: new Date(d.decided_at),
        stage: (l) => (l === 'ar' && stage?.nameAr) || stage?.name || step.stage_key,
      });
    }
  }
  return out.sort((x, y) => x.at.getTime() - y.at.getTime());
}
