import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../../platform/shared/http/validation';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { APP_CONFIG, type AppConfig } from '../../platform/shared/config/config';
import { DatabaseService } from '../../platform/shared/database/database.service';
import { currentDbContext, currentTx, type DbContext } from '../../platform/shared/database/request-context';
import { conflict, forbidden, invalid, notFound } from '../../platform/shared/errors/domain-error';
import { cleanMap, type FieldMap, marksIn, MEMO_FIELDS, suggestedMap, templatePlaces, type TemplatePlaces, writeMarks } from './cts-template-map';

export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const DOCX_MAX_BYTES = 10 * 1024 * 1024;
/** How long an "open in Word" session lasts without a save or a lock refresh from Word. */
const SESSION_HOURS = 8;
/** States in which the author may still change the Word file. */
const EDITABLE = ['draft', 'returned'];

export interface FileVersionView {
  id: string;
  versionNo: number;
  source: 'template' | 'word' | 'upload' | 'restore' | 'approval';
  fileName: string;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
}

export interface EditSessionView {
  /** The WebDAV address Word opens and saves to. */
  url: string;
  /** Opens Word on the person's computer, in edit mode, on that address. */
  wordUrl: string;
  expiresAt: string;
}

export interface LockView {
  userId: string;
  since: string;
  expiresAt: string;
  mine: boolean;
}

/** A session found from the secret in Word's address. */
export interface DavSession {
  sessionId: string;
  ctx: DbContext;
  correspondenceId: string;
  expiresAt: Date;
}

const sha256 = (b: Uint8Array | string) => createHash('sha256').update(b).digest();
const isDocx = (b: Buffer) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const NIL = '00000000-0000-0000-0000-000000000000';

export interface MemoTemplateView {
  id: string;
  name: string;
  nameAr: string | null;
  fileName: string;
  isDefault: boolean;
  /** Departments that may use it (and their sub-departments); empty: everyone. */
  unitIds: string[];
  active: boolean;
  updatedAt: string;
  updatedBy: string;
  sizeBytes: number;
  /** Which memo field each of the template's Word bookmarks holds. */
  fieldMap: FieldMap;
}

interface TemplateRow {
  id: string;
  name: string;
  name_ar: string | null;
  file_name: string;
  is_default: boolean;
  unit_ids: string[];
  active: boolean;
  updated_at: Date;
  updated_by: string;
  size: number;
  field_map: FieldMap;
}

const TEMPLATE_COLS = 'id, name, name_ar, file_name, is_default, unit_ids, active, updated_at, updated_by, octet_length(data) AS size, field_map';

/** A template is open to a memo (c) when it names no department, or the memo's department or one above it. */
const OPEN_TO_UNIT = `(t.unit_ids = '{}' OR t.unit_ids && ARRAY(
  WITH RECURSIVE up AS (
    SELECT o.id, o.parent_id FROM app.org_unit o WHERE o.tenant_id = c.tenant_id AND o.id = c.from_unit_id
    UNION ALL SELECT p.id, p.parent_id FROM app.org_unit p JOIN up ON p.tenant_id = c.tenant_id AND p.id = up.parent_id)
  SELECT id FROM up))`;

function templateView(r: TemplateRow): MemoTemplateView {
  return {
    id: r.id, name: r.name, nameAr: r.name_ar, fileName: r.file_name, isDefault: r.is_default, unitIds: r.unit_ids, active: r.active,
    updatedAt: r.updated_at.toISOString(), updatedBy: r.updated_by, sizeBytes: r.size, fieldMap: r.field_map ?? {},
  };
}

function cleanFileName(name: string | undefined): string {
  return (name?.replace(/[\\/]/g, '').trim() || 'letterhead.docx').slice(0, 200);
}

function checkTemplateFile(data: Buffer): void {
  if (!isDocx(data) || !hasWordDocument(data)) throw invalid('cts_template_not_docx', 'The template must be a Word file (.docx)');
}

/**
 * The memo's Word file: versions, the lock, and the "Edit in Word" session. Word opens the file
 * through WebDAV at an address holding a short-lived secret (no Microsoft 365 needed), and every
 * Ctrl S saves a new version. Download and upload remain as a fallback.
 */
@Injectable()
export class CtsWordService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ------------------------------------------------------------------ signed-in actions

  /** Starts (or restarts) the caller's Word session on a letter they may edit, taking the lock. */
  async startEdit(id: string): Promise<EditSessionView> {
    const { tenantId, userId, companyIds, groupIds, roles } = currentDbContext();
    const letter = await this.editable(id);
    const tx = currentTx();
    await tx.query(`UPDATE app.cts_edit_session SET ended_at = now() WHERE tenant_id = $1 AND correspondence_id = $2 AND user_id = $3 AND ended_at IS NULL`, [
      tenantId,
      id,
      userId,
    ]);
    await this.ensureFirstVersion(id, letter.number);
    const token = randomBytes(32).toString('base64url');
    const { rows } = await tx.query<{ expires_at: Date }>(
      `INSERT INTO app.cts_edit_session (tenant_id, correspondence_id, user_id, token_hash, context, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6)) RETURNING expires_at`,
      [
        tenantId,
        id,
        userId,
        sha256(token),
        JSON.stringify({
          companyIds: companyIds ?? [],
          groupIds: groupIds ?? [],
          roles: roles ?? [],
        }),
        SESSION_HOURS,
      ],
    );
    const url = `${this.config.PORTAL_BASE_URL.replace(/\/$/, '')}/api/v1/cts/dav/${token}/${encodeURIComponent(this.fileName(letter.number))}`;
    return {
      url,
      wordUrl: `ms-word:ofe|u|${url}`,
      expiresAt: rows[0]!.expires_at.toISOString(),
    };
  }

  /** Ends the caller's own Word session (the lock goes with it). */
  async endEdit(id: string): Promise<void> {
    const { tenantId, userId } = currentDbContext();
    await currentTx().query(
      `UPDATE app.cts_edit_session SET ended_at = now() WHERE tenant_id = $1 AND correspondence_id = $2 AND user_id = $3 AND ended_at IS NULL`,
      [tenantId, id, userId],
    );
  }

  /** Who has the file open in Word right now, if anyone. */
  async lock(id: string): Promise<LockView | null> {
    const { tenantId, userId } = currentDbContext();
    const { rows } = await currentTx().query<{
      user_id: string;
      created_at: Date;
      expires_at: Date;
    }>(
      `SELECT user_id, created_at, expires_at FROM app.cts_edit_session
        WHERE tenant_id = $1 AND correspondence_id = $2 AND ended_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC LIMIT 1`,
      [tenantId, id],
    );
    const r = rows[0];
    return r
      ? {
          userId: r.user_id,
          since: r.created_at.toISOString(),
          expiresAt: r.expires_at.toISOString(),
          mine: r.user_id === userId,
        }
      : null;
  }

  async versions(id: string): Promise<FileVersionView[]> {
    await this.readable(id);
    const { rows } = await currentTx().query<{
      id: string;
      version_no: number;
      source: FileVersionView['source'];
      file_name: string;
      size_bytes: number;
      created_by: string;
      created_at: Date;
    }>(
      `SELECT id, version_no, source, file_name, size_bytes, created_by, created_at FROM app.cts_file_version
        WHERE tenant_id = $1 AND correspondence_id = $2 ORDER BY version_no DESC`,
      [currentDbContext().tenantId, id],
    );
    return rows.map((r) => ({
      id: r.id,
      versionNo: r.version_no,
      source: r.source,
      fileName: r.file_name,
      sizeBytes: r.size_bytes,
      createdBy: r.created_by,
      createdAt: r.created_at.toISOString(),
    }));
  }

  /** The current file, or a given version. */
  async file(
    id: string,
    versionNo?: number,
  ): Promise<{
    fileName: string;
    data: Buffer;
    sha256: string;
    createdAt: Date;
    /** A version made at an approval: the approvals printed on it, as they were then. */
    approvals?: { userId: string; decidedAt: string }[] | null;
  }> {
    await this.readable(id);
    const { rows } = await currentTx().query<{
      file_name: string;
      data: Buffer;
      sha256: string;
      created_at: Date;
      approvals: { userId: string; decidedAt: string }[] | null;
    }>(
      `SELECT file_name, data, sha256, created_at, approvals FROM app.cts_file_version
        WHERE tenant_id = $1 AND correspondence_id = $2 AND ($3::int IS NULL OR version_no = $3)
        ORDER BY version_no DESC LIMIT 1`,
      [currentDbContext().tenantId, id, versionNo ?? null],
    );
    const r = rows[0];
    // Before the first save in Word: the memo's template, so the preview shows it from the start.
    if (!r && versionNo === undefined) {
      const { data } = await this.starter(id);
      return { fileName: 'memo.docx', data, sha256: createHash('sha256').update(data).digest('hex'), createdAt: new Date() };
    }
    if (!r) throw notFound('Word file');
    return {
      fileName: r.file_name,
      data: r.data,
      sha256: r.sha256,
      createdAt: r.created_at,
      approvals: r.approvals,
    };
  }

  /**
   * A memo's first file: on its template's letterhead (the one picked, else the default open to
   * its department), else the plain starter page.
   */
  private async starter(id: string): Promise<{ data: Buffer; templateId: string | null }> {
    const { rows } = await currentTx().query<{ id: string; data: Buffer; field_map: FieldMap }>(
      `SELECT t.id, t.data, t.field_map FROM app.cts_correspondence c
         JOIN app.cts_memo_template t ON t.tenant_id = c.tenant_id AND t.active
          AND (t.id = c.memo_template_id OR (c.memo_template_id IS NULL AND t.is_default AND ${OPEN_TO_UNIT}))
        WHERE c.tenant_id = $1 AND c.id = $2
        ORDER BY (t.id = c.memo_template_id) DESC LIMIT 1`,
      [currentDbContext().tenantId, id],
    );
    return rows[0] ? { data: Buffer.from(letterheadMemo(rows[0].data, rows[0].field_map)), templateId: rows[0].id } : { data: Buffer.from(blankMemo()), templateId: null };
  }

  /** Memo templates: all of them for Studio admins, the active ones for everyone else (never the files). */
  async templates(): Promise<MemoTemplateView[]> {
    const { rows } = await currentTx().query<TemplateRow>(
      `SELECT ${TEMPLATE_COLS} FROM app.cts_memo_template
        WHERE tenant_id = $1 AND (active OR (SELECT app.ctx_is_people_admin()))
        ORDER BY is_default DESC, name`,
      [currentDbContext().tenantId],
    );
    return rows.map(templateView);
  }

  /** The templates a memo may use (open to its department), and the one it uses. */
  async templatesFor(id: string): Promise<{ current: string | null; templates: MemoTemplateView[] }> {
    await this.readable(id);
    const { tenantId } = currentDbContext();
    const { rows } = await currentTx().query<TemplateRow>(
      `SELECT t.id, t.name, t.name_ar, t.file_name, t.is_default, t.unit_ids, t.active, t.updated_at, t.updated_by, octet_length(t.data) AS size, t.field_map
         FROM app.cts_correspondence c
         JOIN app.cts_memo_template t ON t.tenant_id = c.tenant_id AND t.active AND ${OPEN_TO_UNIT}
        WHERE c.tenant_id = $1 AND c.id = $2
        ORDER BY t.is_default DESC, t.name`,
      [tenantId, id],
    );
    const cur = await currentTx().query<{ memo_template_id: string | null }>(`SELECT memo_template_id FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      id,
    ]);
    const templates = rows.map(templateView);
    return { current: cur.rows[0]?.memo_template_id ?? templates.find((x) => x.isDefault)?.id ?? null, templates };
  }

  /**
   * Picks a memo's template while it is a draft nobody has written in yet (only template pages so
   * far): the page starts again on the new letterhead, as a new version.
   */
  /**
   * The author signs the memo directly (no approval workflow): the first signature gives it its
   * official reference (SHORT/YEAR/COUNTER). Signing again keeps the same reference.
   */
  async sign(id: string): Promise<{ referenceNo: string }> {
    await this.editable(id);
    const { tenantId, userId } = currentDbContext();
    const { rows } = await currentTx().query<{ ref: string }>(`SELECT app.cts_assign_reference($1, $2) AS ref`, [tenantId, id]);
    // Kept on the memo's record: who signed it, and when.
    await currentTx().query(`INSERT INTO app.cts_event (tenant_id, correspondence_id, kind, actor_id) VALUES ($1, $2, 'sign', $3)`, [tenantId, id, userId]);
    return { referenceNo: rows[0]!.ref };
  }

  async setLetterTemplate(id: string, input: unknown): Promise<{ current: string | null; templates: MemoTemplateView[] }> {
    const { templateId } = parseBody(z.object({ templateId: z.string().uuid() }).strict(), input ?? {});
    const { number } = await this.editable(id);
    const { tenantId } = currentDbContext();
    const written = await currentTx().query(
      `SELECT 1 FROM app.cts_file_version WHERE tenant_id = $1 AND correspondence_id = $2 AND source <> 'template' LIMIT 1`,
      [tenantId, id],
    );
    if (written.rows[0]) throw conflict('cts_template_written', 'The memo already has its own text; the template can only change before it is written in Word');
    const ok = await currentTx().query(
      `SELECT 1 FROM app.cts_correspondence c JOIN app.cts_memo_template t ON t.tenant_id = c.tenant_id AND t.id = $3 AND t.active AND ${OPEN_TO_UNIT}
        WHERE c.tenant_id = $1 AND c.id = $2`,
      [tenantId, id, templateId],
    );
    if (!ok.rows[0]) throw invalid('cts_template_unavailable', 'This template is not open to the memo\'s department');
    await currentTx().query(`UPDATE app.cts_correspondence SET memo_template_id = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, id, templateId]);
    const has = await currentTx().query(`SELECT 1 FROM app.cts_file_version WHERE tenant_id = $1 AND correspondence_id = $2 LIMIT 1`, [tenantId, id]);
    if (has.rows[0]) await this.addVersion(id, number, (await this.starter(id)).data, 'template');
    return this.templatesFor(id);
  }

  /** A template's Word file (Studio admins download what they set). */
  async templateFile(templateId: string): Promise<{ fileName: string; data: Buffer }> {
    const { rows } = await currentTx().query<{ file_name: string; data: Buffer }>(`SELECT file_name, data FROM app.cts_memo_template WHERE tenant_id = $1 AND id = $2`, [
      currentDbContext().tenantId,
      templateId,
    ]);
    if (!rows[0]) throw notFound('Memo template');
    return { fileName: rows[0].file_name, data: rows[0].data };
  }

  /** The places a template offers for the memo's fields (its bookmarks and marks), and how they are mapped. */
  async templatePlaces(templateId: string): Promise<TemplatePlaces & { fieldMap: FieldMap }> {
    const { rows } = await currentTx().query<{ data: Buffer; field_map: FieldMap }>(`SELECT data, field_map FROM app.cts_memo_template WHERE tenant_id = $1 AND id = $2`, [
      currentDbContext().tenantId,
      templateId,
    ]);
    if (!rows[0]) throw notFound('Memo template');
    return { ...templatePlaces(rows[0].data), fieldMap: rows[0].field_map };
  }

  /** Adds a template (tenant-wide Studio admins). The first one becomes the default. */
  async createTemplate(q: { name?: string; nameAr?: string; fileName?: string }, data: Buffer): Promise<MemoTemplateView> {
    await this.requireSettingsAdmin();
    checkTemplateFile(data);
    const { tenantId, userId } = currentDbContext();
    const fileName = cleanFileName(q.fileName);
    const name = (q.name?.trim() || fileName.replace(/\.docx$/i, '')).slice(0, 120);
    const { rows } = await currentTx().query<TemplateRow>(
      `INSERT INTO app.cts_memo_template (tenant_id, name, name_ar, file_name, data, updated_by, field_map, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOT EXISTS (SELECT 1 FROM app.cts_memo_template WHERE tenant_id = $1 AND is_default))
       RETURNING ${TEMPLATE_COLS}`,
      // The bookmarks' likely fields are filled in; the admin checks them in the Studio.
      [tenantId, name, q.nameAr?.trim() || null, fileName, data, userId, JSON.stringify(suggestedMap(data))],
    );
    return templateView(rows[0]!);
  }

  /** Names, departments, default and on/off (tenant-wide Studio admins). */
  async updateTemplate(templateId: string, input: unknown): Promise<MemoTemplateView> {
    await this.requireSettingsAdmin();
    const shape = z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        nameAr: z.string().trim().max(120).nullable().optional(),
        unitIds: z.array(z.string().uuid()).max(200).optional(),
        isDefault: z.literal(true).optional(),
        active: z.boolean().optional(),
        fieldMap: z.record(z.string().min(1).max(80), z.enum(MEMO_FIELDS)).optional(),
      })
      .strict();
    const a = parseBody(shape, input ?? {});
    const { tenantId, userId } = currentDbContext();
    if (a.isDefault) await currentTx().query(`UPDATE app.cts_memo_template SET is_default = false WHERE tenant_id = $1 AND is_default AND id <> $2`, [tenantId, templateId]);
    const { rows } = await currentTx().query<TemplateRow>(
      `UPDATE app.cts_memo_template
          SET name = coalesce($3, name), name_ar = CASE WHEN $4 THEN nullif($5, '') ELSE name_ar END, unit_ids = coalesce($6, unit_ids),
              is_default = CASE WHEN $7 THEN true WHEN $8 = false THEN false ELSE is_default END, active = coalesce($8, active),
              field_map = coalesce($10::jsonb, field_map), updated_by = $9, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${TEMPLATE_COLS}`,
      [
        tenantId,
        templateId,
        a.name ?? null,
        a.nameAr !== undefined,
        a.nameAr ?? null,
        a.unitIds ?? null,
        !!a.isDefault,
        a.active ?? null,
        userId,
        a.fieldMap ? JSON.stringify(cleanMap(a.fieldMap)) : null,
      ],
    );
    if (!rows[0]) throw notFound('Memo template');
    return templateView(rows[0]);
  }

  /** A new Word file for a template; memos already started keep theirs. */
  async replaceTemplateFile(templateId: string, fileName: string | undefined, data: Buffer): Promise<MemoTemplateView> {
    await this.requireSettingsAdmin();
    checkTemplateFile(data);
    const { tenantId, userId } = currentDbContext();
    // Mappings of bookmarks the new file still has are kept; its other bookmarks get their likely fields.
    const old = await currentTx().query<{ field_map: FieldMap }>(`SELECT field_map FROM app.cts_memo_template WHERE tenant_id = $1 AND id = $2`, [tenantId, templateId]);
    const names = new Set(templatePlaces(data).slots.map((x) => x.name));
    const kept = Object.fromEntries(Object.entries(old.rows[0]?.field_map ?? {}).filter(([k]) => names.has(k)));
    const map = { ...suggestedMap(data), ...kept };
    const { rows } = await currentTx().query<TemplateRow>(
      `UPDATE app.cts_memo_template SET data = $3, file_name = $4, field_map = $6, updated_by = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING ${TEMPLATE_COLS}`,
      [tenantId, templateId, data, cleanFileName(fileName), userId, JSON.stringify(map)],
    );
    if (!rows[0]) throw notFound('Memo template');
    return templateView(rows[0]);
  }

  async deleteTemplate(templateId: string): Promise<void> {
    await this.requireSettingsAdmin();
    await currentTx().query(`DELETE FROM app.cts_memo_template WHERE tenant_id = $1 AND id = $2`, [currentDbContext().tenantId, templateId]);
  }

  private async requireSettingsAdmin(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>('SELECT app.ctx_is_people_admin() AS ok');
    if (!rows[0]?.ok) throw forbidden('settings_admin_required', 'Only tenant-wide Studio admins manage memo templates');
  }

  /** The fallback: a Word file uploaded from the person's computer becomes the next version. */
  async upload(id: string, data: Buffer): Promise<FileVersionView> {
    const letter = await this.editable(id);
    return this.addVersion(id, letter.number, data, 'upload');
  }

  /** Makes an older version current again, as a new version (nothing is lost). */
  async restore(id: string, versionNo: number): Promise<FileVersionView> {
    const letter = await this.editable(id);
    const old = await this.file(id, versionNo);
    return this.addVersion(id, letter.number, old.data, 'restore');
  }

  // ------------------------------------------------------------------ Word (WebDAV)

  /** Finds the open session behind a secret and runs fn as that person; null when there is none. */
  async asSession<T>(token: string, fn: (s: DavSession) => Promise<T>): Promise<T | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const found = await this.db.transaction('rw', { tenantId: NIL }, async (tx) => {
      const { rows } = await tx.query<{
        session_id: string;
        tenant_id: string;
        correspondence_id: string;
        user_id: string;
        context: {
          companyIds?: string[];
          groupIds?: string[];
          roles?: string[];
        };
        expires_at: Date;
      }>(`SELECT * FROM app.cts_edit_session_lookup($1)`, [sha256(token)]);
      return rows[0];
    });
    if (!found) return null;
    const ctx: DbContext = {
      tenantId: found.tenant_id,
      userId: found.user_id,
      companyIds: found.context.companyIds ?? [],
      groupIds: found.context.groupIds ?? [],
      roles: found.context.roles ?? [],
    };
    return this.db.transaction('rw', ctx, () =>
      fn({
        sessionId: found.session_id,
        ctx,
        correspondenceId: found.correspondence_id,
        expiresAt: found.expires_at,
      }),
    );
  }

  /** Word's save (PUT): a new version when the bytes changed; the session is kept alive. */
  async saveFromWord(s: DavSession, data: Buffer): Promise<void> {
    const letter = await this.editable(s.correspondenceId);
    const current = await this.file(s.correspondenceId).catch(() => null);
    const kept = current ? Buffer.from(keepPrintedDetails(current.data, data)) : data;
    if (!current || current.sha256 !== sha256(kept).toString('hex')) await this.addVersion(s.correspondenceId, letter.number, kept, 'word');
    await this.refresh(s);
  }

  /** Word's LOCK refresh keeps the session open while the document stays open. */
  async refresh(s: DavSession): Promise<Date> {
    const { rows } = await currentTx().query<{ expires_at: Date }>(
      `UPDATE app.cts_edit_session SET expires_at = least(created_at + interval '12 hours', now() + make_interval(hours => $3))
        WHERE tenant_id = $1 AND id = $2 RETURNING expires_at`,
      [s.ctx.tenantId, s.sessionId, SESSION_HOURS],
    );
    return rows[0]?.expires_at ?? s.expiresAt;
  }

  /** Word closed the document (UNLOCK): the session and the lock end. */
  async closeFromWord(s: DavSession): Promise<void> {
    await currentTx().query(`UPDATE app.cts_edit_session SET ended_at = now() WHERE tenant_id = $1 AND id = $2`, [s.ctx.tenantId, s.sessionId]);
  }

  fileName(number: string | null): string {
    return `${number ?? 'memo'}.docx`;
  }

  // ------------------------------------------------------------------ internals

  private async readable(id: string): Promise<void> {
    const { rows } = await currentTx().query(`SELECT 1 FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`, [currentDbContext().tenantId, id]);
    if (!rows[0]) throw notFound('Letter');
  }

  /** The letter, locked for this transaction, when the caller may change its Word file now. */
  private async editable(id: string): Promise<{ number: string | null }> {
    const { tenantId, userId } = currentDbContext();
    const tx = currentTx();
    const { rows } = await tx.query<{
      cts_state: string;
      opened_by: string | null;
      number: string | null;
    }>(
      `SELECT c.cts_state, t.opened_by, t.number FROM app.cts_correspondence c
         LEFT JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
        WHERE c.tenant_id = $1 AND c.id = $2`,
      [tenantId, id],
    );
    const r = rows[0];
    if (!r) throw notFound('Letter');
    if (r.opened_by !== userId) throw forbidden('cts_not_author', 'Only the author changes the memo while it is a draft or returned');
    // One change at a time on a letter: versions are numbered in order.
    await tx.query(`SELECT 1 FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    if (!EDITABLE.includes(r.cts_state)) throw conflict('cts_not_editable', 'The memo can be changed only while it is a draft or returned to its author');
    const other = await tx.query<{ user_id: string }>(
      `SELECT user_id FROM app.cts_edit_session WHERE tenant_id = $1 AND correspondence_id = $2 AND ended_at IS NULL AND expires_at > now() AND user_id <> $3 LIMIT 1`,
      [tenantId, id, userId],
    );
    if (other.rows[0]) throw conflict('cts_locked', 'Someone else has this memo open in Word');
    return { number: r.number };
  }

  private async ensureFirstVersion(id: string, number: string | null): Promise<void> {
    const { rows } = await currentTx().query(`SELECT 1 FROM app.cts_file_version WHERE tenant_id = $1 AND correspondence_id = $2 LIMIT 1`, [
      currentDbContext().tenantId,
      id,
    ]);
    if (rows[0]) return;
    const first = await this.starter(id);
    // The template it starts from is kept on the memo (the default one, when none was picked).
    if (first.templateId)
      await currentTx().query(`UPDATE app.cts_correspondence SET memo_template_id = coalesce(memo_template_id, $3) WHERE tenant_id = $1 AND id = $2`, [
        currentDbContext().tenantId,
        id,
        first.templateId,
      ]);
    await this.addVersion(id, number, first.data, 'template');
  }

  private async addVersion(id: string, number: string | null, data: Buffer, source: FileVersionView['source']): Promise<FileVersionView> {
    if (data.length === 0 || data.length > DOCX_MAX_BYTES) throw invalid('file_too_large', 'The Word file must be 10 MB or smaller');
    if (!isDocx(data)) throw invalid('not_docx', 'This is not a Word (.docx) file');
    const { tenantId, userId } = currentDbContext();
    const { rows } = await currentTx().query<{
      id: string;
      version_no: number;
      created_at: Date;
    }>(
      `INSERT INTO app.cts_file_version (tenant_id, correspondence_id, version_no, source, file_name, sha256, size_bytes, data, created_by)
       SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4, $5, $6, $7, $8
         FROM app.cts_file_version WHERE tenant_id = $1 AND correspondence_id = $2
       RETURNING id, version_no, created_at`,
      [tenantId, id, source, this.fileName(number), sha256(data).toString('hex'), data.length, data, userId],
    );
    const r = rows[0]!;
    return {
      id: r.id,
      versionNo: r.version_no,
      source,
      fileName: this.fileName(number),
      sizeBytes: data.length,
      createdBy: userId!,
      createdAt: r.created_at.toISOString(),
    };
  }
}

/** The id of the one range of the memo that can be changed in Word: its body. */
const BODY_RANGE = '7301';
/** Read-only except the ranges marked editable (the body); no password, so it is a guide, not a seal. */
const PROTECTION = '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>';

/**
 * The starter memo when the template has no Word file of its own: an A4, right-to-left page with
 * the printed details as placeholders ({{from}}, {{to}}, {{date}}, {{reference}}, {{subject}}),
 * filled in by the preview and the final PDF. The approvals table and the preparer are added at the foot.
 */
export function blankMemo(): Uint8Array {
  const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`);
  const body = memoBody();
  return zipSync({
    '[Content_Types].xml': xml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>',
    ),
    '_rels/.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
    ),
    'word/settings.xml': xml(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${PROTECTION}</w:settings>`),
    'word/styles.xml': xml(
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>' +
        '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-GB" w:bidi="ar-AE"/>' +
        '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:bidi/><w:spacing w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>',
    ),
    'word/document.xml': xml(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        body +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/><w:bidi/></w:sectPr></w:body></w:document>',
    ),
  });
}

/** The memo's printed details and body, as Word paragraphs (on the plain page or on a letterhead). */
function memoBody(o: { title?: boolean } = {}): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const run = (text: string, o: { bold?: boolean; size?: number; color?: string } = {}) =>
    `<w:r><w:rPr>${o.bold ? '<w:b/><w:bCs/>' : ''}${o.color ? `<w:color w:val="${o.color}"/>` : ''}<w:rtl/>${o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : ''}</w:rPr>` +
    text
      .split('\t')
      .map((part) => `<w:t xml:space="preserve">${esc(part)}</w:t>`)
      .join('<w:tab/>') +
    '</w:r>';
  const para = (runs: string, o: { jc?: 'center' | 'left' | 'right'; after?: number; border?: boolean; tabs?: boolean } = {}) =>
    `<w:p><w:pPr><w:bidi/>${o.border ? '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="0F2A5C"/></w:pBdr>' : ''}` +
    `${o.tabs ? '<w:tabs><w:tab w:val="left" w:pos="5200"/></w:tabs>' : ''}<w:spacing w:after="${o.after ?? 120}"/>${o.jc ? `<w:jc w:val="${o.jc}"/>` : ''}</w:pPr>${runs}</w:p>`;
  const label = (l: string, v: string) => run(`${l} `, { bold: true, color: '5B6B85' }) + run(v);
  return (
    (o.title === false ? '' : para(run('مذكرة داخلية', { bold: true, size: 36, color: '0F2A5C' }), { border: true, after: 240 })) +
    para(label('من:', '{{from}}') + run('\t') + label('إلى:', '{{to}}'), { tabs: true }) +
    para(label('التاريخ:', '{{date}}') + run('\t') + label('الرقم المرجعي:', '{{reference}}'), { tabs: true, after: 240 }) +
    para(run('الموضوع: {{subject}}', { bold: true, size: 26 }), { jc: 'center', border: true, after: 320 }) +
    // The body: the only part that can be changed in Word, and empty to start with.
    `<w:permStart w:id="${BODY_RANGE}" w:edGrp="everyone"/>` +
    para(run('')) +
    `<w:permEnd w:id="${BODY_RANGE}"/>`
  );
}

/**
 * A new memo on the organisation's letterhead (a Word file set in the Studio): its page size,
 * margins, header, footer and background stay; the printed details and the body are added at the
 * start of the page. A file that is not a Word document is refused when it is set, not here.
 */
export function letterheadMemo(template: Uint8Array, fieldMap: FieldMap = {}): Uint8Array {
  const files = unzipSync(template);
  // Bookmarks mapped in the Studio get their field's {{mark}}.
  writeMarks(files, fieldMap);
  const doc = files['word/document.xml'];
  if (!doc) return blankMemo();
  let xml = strFromU8(doc);
  const open = xml.match(/<w:body[^>]*>/);
  if (!open || open.index === undefined) return blankMemo();
  // The letterhead stays on every page: pictures behind the text move into the page header.
  xml = letterheadToHeader(files, xml);
  const own = withBodyRange(xml);
  const marks = marksIn(files);
  if (own) {
    // The template lays out the memo itself: its {{body}} paragraph is where the memo is written.
    files['word/document.xml'] = strToU8(own);
  } else if (DETAILS.some((k) => marks.has(k)) && ownRange(xml)) {
    // The template already marks its editable part (Word's "Restrict editing" exceptions): that is the body.
    files['word/document.xml'] = strToU8(ownRange(xml)!);
  } else if (DETAILS.some((k) => marks.has(k))) {
    // The template prints the details itself (in its header, say) but marks no body: the whole page is the body.
    files['word/document.xml'] = strToU8(wholePageBody(xml));
  } else {
    // The preparer's line sits at the foot of the text area, above the letterhead's bottom band.
    xml = xml.replace(/<w:pgMar\b[^>]*>/, (tag) => {
      const bottom = /w:bottom="(\d+)"/.exec(tag)?.[1];
      return bottom ? tag.replace(/w:footer="\d+"/, `w:footer="${bottom}"`) : tag;
    });
    const at = xml.lastIndexOf('<w:sectPr');
    const cut = at > 0 ? at : xml.indexOf('</w:body>');
    files['word/document.xml'] = strToU8(xml.slice(0, cut) + memoBody({ title: false }) + xml.slice(cut));
  }
  protectAllButBody(files);
  return zipSync(files);
}

/** The details a template may print itself; with any of them, no details block is added. */
const DETAILS = ['from', 'to', 'date', 'reference', 'subject'];

/**
 * A template whose page already has an editable range (made in Word with Restrict editing): it
 * becomes the memo's body range. The empty paragraphs after it are dropped (but the last one), so
 * they do not push the approvals table onto a page of its own. Null when the page has no range.
 */
function ownRange(xml: string): string | null {
  const start = /<w:permStart\b[^>]*w:id="([^"]+)"[^>]*\/>/.exec(xml);
  if (!start) return null;
  const id = start[1]!;
  const endRe = new RegExp(`<w:permEnd\\b[^>]*w:id="${id.replace(/[^\w-]/g, '')}"[^>]*/>`);
  const end = endRe.exec(xml.slice(start.index));
  if (!end) return null;
  const endAt = start.index + end.index;
  const mark = (tag: string) => tag.replace(/w:id="[^"]+"/, `w:id="${BODY_RANGE}"`);
  const after = xml.slice(endAt + end[0].length);
  const sect = after.lastIndexOf('<w:sectPr');
  const tail = sect >= 0 ? after.slice(0, sect) : after;
  const paras = [...tail.matchAll(/<w:p\b(?:(?!<w:p\b)[\s\S])*?<\/w:p>|<w:p\b[^>]*\/>/g)];
  const empty = (p: string) => !/<w:t\b|<w:drawing\b|<w:pict\b|<w:object\b|<w:fldSimple\b|<w:instrText\b|<w:br\b[^>]*w:type="page"/.test(p);
  let kept = tail;
  // Keep the last paragraph (a table needs one after it, and its bookmarks stay); drop the empty ones before it.
  for (const m of paras.slice(0, -1).reverse()) if (empty(m[0]) && !/<w:bookmarkStart\b/.test(m[0])) kept = kept.slice(0, m.index) + kept.slice(m.index! + m[0].length);
  return xml.slice(0, start.index) + mark(start[0]) + xml.slice(start.index + start[0].length, endAt) + mark(end[0]) + kept + (sect >= 0 ? after.slice(sect) : '');
}

/** Everything on the page (before its section settings) becomes the editable body. */
function wholePageBody(xml: string): string {
  const open = /<w:body\b[^>]*>/.exec(xml);
  if (!open) return xml;
  const start = open.index + open[0].length;
  const close = xml.lastIndexOf('</w:body>');
  const sect = xml.lastIndexOf('<w:sectPr', close);
  const end = sect > start ? sect : close;
  const inner = xml.slice(start, end);
  const content = /<w:p\b/.test(inner) ? inner : '<w:p/>';
  return `${xml.slice(0, start)}<w:permStart w:id="${BODY_RANGE}" w:edGrp="everyone"/>${content}<w:permEnd w:id="${BODY_RANGE}"/>${xml.slice(end)}`;
}

/**
 * A template that marks where the memo is written with {{body}} (in a paragraph of its own): that
 * paragraph becomes the empty, editable body, keeping its formatting. Null when there is no mark.
 */
function withBodyRange(xml: string): string | null {
  const text = (p: string) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
  const para = [...xml.matchAll(/<w:p\b(?:(?!<w:p\b)[\s\S])*?<\/w:p>/g)].find((m) => text(m[0]).includes('{{body}}'));
  if (!para || para.index === undefined) return null;
  const pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(para[0])?.[0] ?? '';
  const rPr = /<w:r\b[^>]*>\s*(<w:rPr>[\s\S]*?<\/w:rPr>)/.exec(para[0])?.[1] ?? '';
  const body = `<w:permStart w:id="${BODY_RANGE}" w:edGrp="everyone"/><w:p>${pPr}<w:r>${rPr}</w:r></w:p><w:permEnd w:id="${BODY_RANGE}"/>`;
  return xml.slice(0, para.index) + body + xml.slice(para.index + para[0].length);
}

/** Only the body's range can be changed in Word: the letterhead and the printed details are read-only. */
function protectAllButBody(files: Record<string, Uint8Array>): void {
  const path = 'word/settings.xml';
  const settings = files[path] && strFromU8(files[path]);
  if (!settings) return;
  const clean = settings.replace(/<w:documentProtection\b[^>]*\/>/g, '');
  // Word keeps a strict order in w:settings: documentProtection goes before the first of the settings that follow it.
  const after =
    'autoFormatOverride|styleLockTheme|styleLockQFSet|defaultTabStop|autoHyphenation|consecutiveHyphenLimit|hyphenationZone|doNotHyphenateCaps|' +
    'showEnvelope|summaryLength|clickAndTypeStyle|defaultTableStyle|evenAndOddHeaders|bookFoldRevPrinting|bookFoldPrinting|bookFoldPrintingSheets|' +
    'drawingGridHorizontalSpacing|drawingGridVerticalSpacing|displayHorizontalDrawingGridEvery|displayVerticalDrawingGridEvery|' +
    'doNotUseMarginsForDrawingGridOrigin|drawingGridHorizontalOrigin|drawingGridVerticalOrigin|doNotShadeFormData|noPunctuationKerning|' +
    'characterSpacingControl|printTwoOnOne|strictFirstAndLastChars|noLineBreaksAfter|noLineBreaksBefore|savePreviewPicture|' +
    'doNotValidateAgainstSchema|saveInvalidXml|ignoreMixedContent|alwaysShowPlaceholderText|doNotDemarcateInvalidXml|saveXmlDataOnly|' +
    'useXSLTWhenSaving|saveThroughXslt|showXMLTags|alwaysMergeEmptyNamespace|updateFields|hdrShapeDefaults|footnotePr|endnotePr|compat|' +
    'docVars|rsids|attachedSchema|themeFontLang|clrSchemeMapping|doNotIncludeSubdocsInStats|doNotAutoCompressPictures|forceUpgrade|captions|' +
    'readModeInkLockDown|smartTagType|schemaLibrary|shapeDefaults|doNotEmbedSmartTags|decimalSymbol|listSeparator';
  const at = clean.search(new RegExp(`<(?:w:(?:${after})\\b|m:mathPr\\b|w1[45]:)`));
  const close = clean.lastIndexOf('</w:settings>');
  if (close < 0) return;
  const pos = at > 0 ? at : close;
  files[path] = strToU8(clean.slice(0, pos) + PROTECTION + clean.slice(pos));
}

/**
 * Word saves the file it was given, with the details filled in: the part before the body's range
 * goes back to the stored file's (the placeholders), so the details stay those set on the memo page.
 * Headers and footers come back whole. Files without the range (written before it existed) keep their page as saved.
 */
export function keepPrintedDetails(stored: Uint8Array, saved: Uint8Array): Uint8Array {
  try {
    const a = unzipSync(stored);
    const b = unzipSync(saved);
    const before = a['word/document.xml'] && strFromU8(a['word/document.xml']);
    const after = b['word/document.xml'] && strFromU8(b['word/document.xml']);
    if (!before || !after) return saved;
    // Headers and footers are read-only: the stored ones (with their {{marks}}) come back as they were.
    let headers = false;
    for (const part of Object.keys(a)) {
      if (/^word\/(header|footer)\d*\.xml$/.test(part) && b[part]) {
        b[part] = a[part]!;
        headers = true;
      }
    }
    const start = (x: string) => x.search(new RegExp(`<w:permStart\\b[^>]*w:id="${BODY_RANGE}"`));
    const i = start(before);
    const j = start(after);
    const bodyOpen = (x: string) => {
      const m = /<w:body\b[^>]*>/.exec(x);
      return m ? m.index + m[0].length : -1;
    };
    if (i < 0 || j < 0 || bodyOpen(before) < 0 || bodyOpen(after) < 0) return headers ? zipSync(b) : saved;
    b['word/document.xml'] = strToU8(after.slice(0, bodyOpen(after)) + before.slice(bodyOpen(before), i) + after.slice(j));
    return zipSync(b);
  } catch {
    return saved;
  }
}

/**
 * Moves the paragraphs holding pictures placed behind the text (a full-page letterhead) from the
 * body into the default page header, with the pictures' links, so they repeat on every page.
 * Returns the body without them.
 */
function letterheadToHeader(files: Record<string, Uint8Array>, xml: string): string {
  const paras = [...xml.matchAll(/<w:p\b(?:(?!<w:p\b)[\s\S])*?<\/w:p>/g)].filter((m) => /<wp:anchor\b[^>]*behindDoc="1"/.test(m[0]));
  if (!paras.length) return xml;
  const relsPath = 'word/_rels/document.xml.rels';
  const types = '[Content_Types].xml';
  const rels = files[relsPath] ? strFromU8(files[relsPath]) : '';
  if (!rels || !files[types]) return xml;
  const moved = paras.map((m) => m[0]).join('');
  // The links the pictures use (r:embed="rIdN"), copied for the header.
  const ids = [...new Set([...moved.matchAll(/r:(?:embed|link|id)="([^"]+)"/g)].map((m) => m[1]!))];
  const headerRels = ids
    .map((id) => new RegExp(`<Relationship\\b[^>]*Id="${id}"[^>]*/>`).exec(rels)?.[0])
    .filter(Boolean)
    .join('');
  const root = /<w:document\b([^>]*)>/.exec(xml)?.[1] ?? ` xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
  files['word/cts-letterhead.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr${root}>${moved}</w:hdr>`);
  files['word/_rels/cts-letterhead.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${headerRels}</Relationships>`,
  );
  files[relsPath] = strToU8(
    rels.replace(
      '</Relationships>',
      '<Relationship Id="rIdCtsLetterhead" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="cts-letterhead.xml"/></Relationships>',
    ),
  );
  files[types] = strToU8(
    strFromU8(files[types]).replace(
      '</Types>',
      '<Override PartName="/word/cts-letterhead.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>',
    ),
  );
  let body = xml;
  for (const m of paras) body = body.replace(m[0], '');
  // The new header replaces the default one (and the first page's, if the letterhead had its own).
  const sect = body.lastIndexOf('<w:sectPr');
  if (sect < 0) return body;
  const tagEnd = body.indexOf('>', sect);
  const head = body.slice(0, tagEnd + 1);
  const rest = body
    .slice(tagEnd + 1)
    .replace(/<w:headerReference\b[^>]*w:type="(default|first)"[^>]*\/>/g, '')
    .replace(/<w:titlePg\/>/g, '');
  return `${head}<w:headerReference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" w:type="default" r:id="rIdCtsLetterhead"/>${rest}`;
}

/** True when the bytes are a Word document (a zip with word/document.xml). */
function hasWordDocument(data: Uint8Array): boolean {
  try {
    return !!unzipSync(data, { filter: (f) => f.name === 'word/document.xml' })['word/document.xml'];
  } catch {
    return false;
  }
}
