import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { strToU8, zipSync } from 'fflate';
import { APP_CONFIG, type AppConfig } from '../../platform/shared/config/config';
import { DatabaseService } from '../../platform/shared/database/database.service';
import { currentDbContext, currentTx, type DbContext } from '../../platform/shared/database/request-context';
import { conflict, forbidden, invalid, notFound } from '../../platform/shared/errors/domain-error';

export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const DOCX_MAX_BYTES = 10 * 1024 * 1024;
/** How long an "open in Word" session lasts without a save or a lock refresh from Word. */
const SESSION_HOURS = 8;
/** States in which the author may still change the Word file. */
const EDITABLE = ['draft', 'returned'];

export interface FileVersionView {
  id: string;
  versionNo: number;
  source: 'template' | 'word' | 'upload' | 'restore';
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
  }> {
    await this.readable(id);
    const { rows } = await currentTx().query<{
      file_name: string;
      data: Buffer;
      sha256: string;
      created_at: Date;
    }>(
      `SELECT file_name, data, sha256, created_at FROM app.cts_file_version
        WHERE tenant_id = $1 AND correspondence_id = $2 AND ($3::int IS NULL OR version_no = $3)
        ORDER BY version_no DESC LIMIT 1`,
      [currentDbContext().tenantId, id, versionNo ?? null],
    );
    const r = rows[0];
    // Before the first save in Word: the memo's template, so the preview shows it from the start.
    if (!r && versionNo === undefined) {
      const data = Buffer.from(blankMemo());
      return { fileName: 'memo.docx', data, sha256: createHash('sha256').update(data).digest('hex'), createdAt: new Date() };
    }
    if (!r) throw notFound('Word file');
    return {
      fileName: r.file_name,
      data: r.data,
      sha256: r.sha256,
      createdAt: r.created_at,
    };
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
    if (!current || current.sha256 !== sha256(data).toString('hex')) await this.addVersion(s.correspondenceId, letter.number, data, 'word');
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
    if (!rows[0]) await this.addVersion(id, number, Buffer.from(blankMemo()), 'template');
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

/**
 * The starter memo when the template has no Word file of its own: an A4, right-to-left page with
 * the printed details as placeholders ({{from}}, {{to}}, {{date}}, {{reference}}, {{subject}}),
 * filled in by the preview and the final PDF. The approvals table and the preparer are added at the foot.
 */
export function blankMemo(): Uint8Array {
  const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`);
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
  const body =
    para(run('مذكرة داخلية', { bold: true, size: 36, color: '0F2A5C' }), { border: true, after: 240 }) +
    para(label('من:', '{{from}}') + run('\t') + label('إلى:', '{{to}}'), { tabs: true }) +
    para(label('التاريخ:', '{{date}}') + run('\t') + label('الرقم المرجعي:', '{{reference}}'), { tabs: true, after: 240 }) +
    para(run('الموضوع: {{subject}}', { bold: true, size: 26 }), { jc: 'center', border: true, after: 320 }) +
    para(run('السادة / {{to}}   المحترمين،')) +
    para(run('تحية طيبة وبعد،'), { after: 240 }) +
    para(run('اكتب نص المذكرة هنا.'), { after: 480 }) +
    para(run('وتفضلوا بقبول فائق الاحترام،'), { after: 360 });
  return zipSync({
    '[Content_Types].xml': xml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    ),
    '_rels/.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    ),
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
