import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { ApprovalService } from '../../platform/approval/public-api';
import { CatalogService } from '../../platform/catalog/public-api';
import { detectLanguage, libreOfficePdf, type PdfConverter, readPlaceholders, renderDocx, type SignatureTable } from '../../platform/documents/public-api';
import { APP_CONFIG, type AppConfig } from '../../platform/shared/config/config';
import { currentDbContext, currentTx } from '../../platform/shared/database/request-context';
import { isPgError } from '../../platform/shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../../platform/shared/errors/domain-error';
import { parseBody } from '../../platform/shared/http/validation';
import { CtsWordService } from './cts-word.service';
import { qrPng, verifyUrl, withMemoFooter } from './cts-qr';
import { oneSignatureEach } from './cts-signatures';
import { cleanMap, mappingPreview, MEMO_FIELDS } from './cts-template-map';

export const CTS_PDF_CONVERTER = Symbol('CTS_PDF_CONVERTER');

const uuid = z.uuid();
const target = z.union([z.object({ unitId: uuid }).strict(), z.object({ userId: uuid }).strict(), z.object({ partyId: uuid }).strict()]);
type Target = z.infer<typeof target>;
const tag = z
  .string()
  .trim()
  .transform((s) => s.replace(/^#/, '').toLowerCase())
  .pipe(z.string().min(1).max(40));

export const detailsInput = z
  .object({
    subject: z.string().trim().min(1).max(160).optional(),
    to: z.array(target).max(20).optional(),
    designatedUserId: uuid.nullable().optional(),
    cc: z.array(target).max(30).optional(),
    priority: z.number().int().min(1).max(4).optional(),
    classification: z.enum(['normal', 'confidential', 'restricted']).optional(),
    documentDate: z.iso.date().optional(),
    dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
    tags: z.array(tag).max(20).optional(),
    /** One of the Studio flows offered by workflows(); null: the memo service's own. */
    workflowVersionId: uuid.nullable().optional(),
    /** Outgoing (to external parties) or internal; only while the author edits. */
    external: z.boolean().optional(),
  })
  .strict();

export const DISPATCH_METHODS = ['email', 'hand', 'post', 'courier', 'other'] as const;
const dispatchInput = z
  .object({
    partyId: uuid,
    method: z.enum(DISPATCH_METHODS),
    note: z.string().trim().max(500).default(''),
    /** When it went; now when left out. */
    at: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

/** An incoming letter, registered by the incoming mail clerk and sent on at once. */
export const incomingInput = z
  .object({
    partyId: uuid,
    externalRef: z.string().trim().min(1).max(100),
    externalDate: z.iso.date(),
    subject: z.string().trim().min(1).max(160),
    to: z.array(z.union([z.object({ unitId: uuid }).strict(), z.object({ userId: uuid }).strict()])).min(1).max(20),
    cc: z.array(z.union([z.object({ unitId: uuid }).strict(), z.object({ userId: uuid }).strict()])).max(30).default([]),
    priority: z.number().int().min(1).max(4).default(4),
    classification: z.enum(['normal', 'confidential', 'restricted']).default('normal'),
    dueAt: z.iso.datetime({ offset: true }).nullable().default(null),
    tags: z.array(tag).max(20).default([]),
  })
  .strict();

export interface RecipientView {
  kind: 'to' | 'cc' | 'designated';
  unitId: string | null;
  userId: string | null;
  partyId: string | null;
  name: string;
  nameAr: string | null;
  /** Read (CC) or done (To, designated) by the recipient, once sent. */
  readAt: string | null;
  doneAt: string | null;
  /** An external party's copy: when and how it went out. */
  dispatch: { at: string; method: string; note: string; byName: string } | null;
}

export type JournalKind = 'transfer' | 'sign' | 'copy' | 'remind' | 'consult' | 'complete';

const actInput = z
  .object({
    kind: z.enum(['copy', 'remind', 'consult', 'complete']),
    people: z.array(uuid).max(50).default([]),
    /** A copy to departments goes to each one's head (or the nearest head above). */
    units: z.array(uuid).max(20).default([]),
    note: z.string().trim().max(2000).optional(),
    stageKey: z.string().max(100).optional(),
  })
  .strict();

/** The memo's record, as the SQL function cts_history gives it (dates as ISO text). */
export interface MemoHistory {
  stages: { key: string; name: string; nameAr?: string | null }[];
  steps: {
    id: string;
    stageKey: string;
    stageIndex: number;
    round: number;
    state: string;
    openedAt: string | null;
    closedAt: string | null;
    approvers: { userId: string; pending: boolean; openedAt: string | null }[];
  }[];
  decisions: { stepId: string; actorId: string; onBehalfOf: string | null; decision: string; comment: string; at: string }[];
  deliveries: { id: string; userId: string | null; purpose: 'action' | 'info'; at: string; readAt: string | null; doneAt: string | null; doneBy: string | null }[];
  events: { id: string; kind: JournalKind; actorId: string; people: string[]; purpose: string | null; stageKey: string | null; note: string; at: string }[];
  opened: { userId: string; taskId: string; at: string }[];
}

export interface LinkView {
  taskId: string;
  /** A memo (opens on the memo page) or a case (a request, on its own page). */
  kind: 'memo' | 'case';
  /** "to": linked from this memo; "from": another memo links to this one. */
  direction: 'to' | 'from';
  number: string | null;
  referenceNo: string | null;
  title: string;
  state: string;
  linkedBy: string;
  linkedAt: string;
}

export interface MemoView {
  id: string;
  number: string | null;
  referenceNo: string | null;
  state: string;
  ctsState: string;
  direction: string;
  subject: string;
  priority: number;
  classification: string;
  documentDate: string;
  dueAt: string | null;
  tags: string[];
  /** The Studio flow chosen for this memo; null: the memo service's own. */
  workflowVersionId: string | null;
  from: {
    unitId: string | null;
    name: string | null;
    nameAr: string | null;
    shortCode: string | null;
  };
  /** Incoming: who sent it, with their own reference and date. */
  external: { partyId: string; name: string; nameAr: string | null; ref: string | null; date: string | null } | null;
  author: { userId: string; name: string };
  /** May the caller record how a party's copy went out (the author, or a correspondence clerk)? */
  canDispatch: boolean;
  recipients: RecipientView[];
  /** May the caller change the details and the Word file now? */
  editable: boolean;
  lock: { userId: string; name: string; mine: boolean; since: string } | null;
  currentVersion: {
    versionNo: number;
    createdAt: string;
    createdBy: string;
    createdByName: string;
    source: string;
  } | null;
  createdAt: string;
  /** The caller's own delivery task, when they received the memo: for action (To, designated) or information (CC). */
  myDelivery: {
    id: string;
    purpose: 'action' | 'info';
    readAt: string | null;
    doneAt: string | null;
  } | null;
}

interface LetterRow {
  id: string;
  number: string | null;
  state: string;
  priority: number;
  short_description: string;
  opened_by: string | null;
  created_at: Date;
  direction: string;
  cts_state: string;
  classification: string;
  document_date: string;
  due_at: Date | null;
  tags: string[];
  workflow_version_id: string | null;
  reference_no: string | null;
  form_data: Record<string, unknown>;
  from_unit_id: string | null;
  unit_name: string | null;
  unit_name_ar: string | null;
  unit_short_code: string | null;
  from_party_id: string | null;
  party_name: string | null;
  party_name_ar: string | null;
  external_ref: string | null;
  external_date: string | null;
}

const EDITABLE = ['draft', 'returned'];
/** Whether the sent memo prints its verification QR code (off until a place on the page is chosen). */
const PRINT_VERIFY_QR = false;
const CACHE_SIZE = 40;

/**
 * The memo itself for the memo page: its details (recipients, priority, privacy, dates, tags),
 * and the preview: the Word file with the details filled in and the approvals table added,
 * turned into a PDF by the same engine as the final document, so what you see is what is sent.
 */
@Injectable()
export class CtsMemoService {
  private readonly log = new Logger('CtsMemo');
  private readonly toPdf: PdfConverter;
  private readonly previews = new Map<string, Buffer>();
  private readonly portalUrl: string;

  constructor(
    private readonly word: CtsWordService,
    private readonly approvals: ApprovalService,
    private readonly catalog: CatalogService,
    @Inject(APP_CONFIG) config: AppConfig,
    @Optional() @Inject(CTS_PDF_CONVERTER) toPdf?: PdfConverter,
  ) {
    this.portalUrl = config.PORTAL_BASE_URL;
    this.toPdf = toPdf ?? libreOfficePdf(config.DOCUMENTS_PDF_CONVERTER, (m) => this.log.warn(`Preview not made: ${m}`), { warmUp: true });
  }

  async view(id: string): Promise<MemoView> {
    const { userId } = currentDbContext();
    const r = await this.row(id);
    const [recipients, lock, versions, mine, clerk] = await Promise.all([
      this.recipients(id),
      this.word.lock(id),
      this.word.versions(id),
      this.myDelivery(id),
      this.isClerk(),
    ]);
    const names = await this.names([r.opened_by, lock?.userId, versions[0]?.createdBy].filter((x): x is string => !!x));
    // A draft starts with an empty subject (not the service's name the task is titled with until then).
    const subject = typeof r.form_data.subject === 'string' && r.form_data.subject ? r.form_data.subject : r.cts_state === 'draft' ? '' : r.short_description;
    return {
      id: r.id,
      number: r.number,
      referenceNo: r.reference_no,
      state: r.state,
      ctsState: r.cts_state,
      direction: r.direction,
      subject,
      priority: r.priority,
      classification: r.classification,
      documentDate: r.document_date,
      dueAt: r.due_at?.toISOString() ?? null,
      tags: r.tags,
      workflowVersionId: r.workflow_version_id,
      from: {
        unitId: r.from_unit_id,
        name: r.unit_name,
        nameAr: r.unit_name_ar,
        shortCode: r.unit_short_code,
      },
      external: r.from_party_id
        ? { partyId: r.from_party_id, name: r.party_name ?? '', nameAr: r.party_name_ar, ref: r.external_ref, date: r.external_date }
        : null,
      author: {
        userId: r.opened_by ?? '',
        name: (r.opened_by && names.get(r.opened_by)) || '',
      },
      canDispatch: r.direction === 'outgoing' && (r.cts_state === 'sent' || r.cts_state === 'closed') && (r.opened_by === userId || clerk),
      recipients,
      editable: r.opened_by === userId && EDITABLE.includes(r.cts_state),
      lock: lock
        ? {
            userId: lock.userId,
            name: names.get(lock.userId) ?? '',
            mine: lock.mine,
            since: lock.since,
          }
        : null,
      currentVersion: versions[0]
        ? {
            versionNo: versions[0].versionNo,
            createdAt: versions[0].createdAt,
            createdBy: versions[0].createdBy,
            createdByName: names.get(versions[0].createdBy) ?? '',
            source: versions[0].source,
          }
        : null,
      createdAt: r.created_at.toISOString(),
      myDelivery: mine
        ? {
            id: mine.id,
            purpose: mine.purpose,
            readAt: mine.read_at?.toISOString() ?? null,
            doneAt: mine.done_at?.toISOString() ?? null,
          }
        : null,
    };
  }

  /**
   * The recipient opened the memo: their delivery is read. A copy for information (CC) ends there;
   * one for action stays in their To-Do until they mark it done.
   */
  async markRead(id: string): Promise<MemoView> {
    const d = await this.myDelivery(id, true);
    if (d && !d.read_at) {
      const { tenantId, userId } = currentDbContext();
      const tx = currentTx();
      await tx.query(`UPDATE app.cts_delivery SET read_at = now(), read_by = $3 WHERE tenant_id = $1 AND id = $2 AND read_at IS NULL`, [
        tenantId,
        d.id,
        userId,
      ]);
      if (d.purpose === 'info') await this.closeDelivery(d.id);
    }
    return this.view(id);
  }

  /** The recipient has dealt with the memo (for action): the delivery task closes. */
  async markDone(id: string): Promise<MemoView> {
    const d = await this.myDelivery(id, true);
    if (!d) throw forbidden('cts_not_recipient', 'Only a recipient marks the memo as done');
    if (!d.done_at) {
      const { tenantId, userId } = currentDbContext();
      await currentTx().query(
        `UPDATE app.cts_delivery SET read_at = coalesce(read_at, now()), read_by = coalesce(read_by, $3), done_at = now(), done_by = $3
          WHERE tenant_id = $1 AND id = $2 AND done_at IS NULL`,
        [tenantId, d.id, userId],
      );
      await this.closeDelivery(d.id);
    }
    return this.view(id);
  }

  private async closeDelivery(deliveryId: string): Promise<void> {
    await currentTx().query(`UPDATE app.task SET state = 'closed' WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL`, [
      currentDbContext().tenantId,
      deliveryId,
    ]);
  }

  private async myDelivery(id: string, lock = false) {
    const { tenantId, userId } = currentDbContext();
    const { rows } = await currentTx().query<{
      id: string;
      purpose: 'action' | 'info';
      read_at: Date | null;
      done_at: Date | null;
    }>(
      `SELECT d.id, d.purpose, d.read_at, d.done_at FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
        WHERE d.tenant_id = $1 AND d.correspondence_id = $2 AND t.assigned_to = $3 AND t.deleted_at IS NULL
        ORDER BY d.purpose LIMIT 1${lock ? ' FOR UPDATE OF d' : ''}`,
      [tenantId, id, userId],
    );
    return rows[0];
  }

  /** The author changes the details while the memo is a draft or returned. */
  async update(id: string, input: unknown): Promise<MemoView> {
    const p = detailsInput.safeParse(input);
    if (!p.success) throw invalid('validation_failed', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const d = p.data;
    const { tenantId, userId } = currentDbContext();
    const tx = currentTx();
    const r = await this.row(id);
    if (r.opened_by !== userId) throw forbidden('cts_not_author', 'Only the author changes the memo while it is a draft or returned');
    if (!EDITABLE.includes(r.cts_state)) throw conflict('cts_not_editable', 'The memo can be changed only while it is a draft or returned to its author');
    await tx.query(`SELECT 1 FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);

    if (d.subject !== undefined) {
      await tx.query(`UPDATE app.cts_correspondence SET form_data = form_data || jsonb_build_object('subject', $3::text) WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        id,
        d.subject,
      ]);
      await tx.query(`UPDATE app.task SET short_description = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, id, d.subject]);
    }
    if (d.priority !== undefined) await tx.query(`UPDATE app.task SET priority = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, id, d.priority]);
    const sets: string[] = [];
    const params: unknown[] = [tenantId, id];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    if (d.classification !== undefined) set('classification', d.classification);
    if (d.documentDate !== undefined) set('document_date', d.documentDate);
    if (d.dueAt !== undefined) set('due_at', d.dueAt);
    if (d.tags !== undefined) set('tags', [...new Set(d.tags)]);
    if (d.workflowVersionId !== undefined) {
      const offered = d.workflowVersionId === null ? null : (await this.workflows(id)).find((w) => w.versionId === d.workflowVersionId);
      if (d.workflowVersionId !== null && !offered) throw invalid('cts_workflow_unknown', 'That workflow is not offered for memos');
      // The memo service's own flow is the default: it is stored as no choice.
      set('workflow_version_id', offered?.own ? null : d.workflowVersionId);
    }
    if (d.external !== undefined) set('direction', d.external ? 'outgoing' : 'internal');
    if (sets.length) await tx.query(`UPDATE app.cts_correspondence SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2`, params);
    const outgoing = d.external ?? r.direction === 'outgoing';

    if (d.to !== undefined || d.cc !== undefined || d.designatedUserId !== undefined || d.external === false) {
      const now = await this.recipients(id);
      const keep = (kind: RecipientView['kind']) =>
        now
          .filter((x) => x.kind === kind)
          .map((x): Target => (x.unitId ? { unitId: x.unitId } : x.partyId ? { partyId: x.partyId } : { userId: x.userId! }));
      // Back to internal: the external parties leave the memo.
      const internalOnly = (xs: Target[]) => (outgoing ? xs : xs.filter((x) => !('partyId' in x)));
      if (!outgoing && [...(d.to ?? []), ...(d.cc ?? [])].some((x) => 'partyId' in x)) {
        throw invalid('cts_party_internal', 'External parties receive outgoing memos only; switch the memo to external first');
      }
      const to = internalOnly(d.to ?? keep('to'));
      const cc = internalOnly(d.cc ?? keep('cc'));
      const designated = d.designatedUserId !== undefined ? d.designatedUserId : (now.find((x) => x.kind === 'designated')?.userId ?? null);
      const key = (x: Target) => ('unitId' in x ? `u:${x.unitId}` : 'partyId' in x ? `x:${x.partyId}` : `p:${x.userId}`);
      const toKeys = new Set(to.map(key));
      if (cc.some((x) => toKeys.has(key(x)))) throw invalid('cts_cc_duplicate', 'Someone cannot be both a recipient and in CC');
      await tx.query(`DELETE FROM app.cts_recipient WHERE tenant_id = $1 AND correspondence_id = $2`, [tenantId, id]);
      const rows: [string, Target][] = [
        ...to.map((x) => ['to', x] as [string, Target]),
        ...cc.map((x) => ['cc', x] as [string, Target]),
        ...(designated ? [['designated', { userId: designated }] as [string, Target]] : []),
      ];
      await this.insertRecipients(id, rows);
    }
    return this.view(id);
  }

  private async insertRecipients(id: string, rows: [string, Target][]): Promise<void> {
    const { tenantId } = currentDbContext();
    let pos = 0;
    for (const [kind, x] of rows) {
      try {
        await currentTx().query(
          `INSERT INTO app.cts_recipient (tenant_id, correspondence_id, kind, unit_id, user_id, party_id, position) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [tenantId, id, kind, 'unitId' in x ? x.unitId : null, 'userId' in x ? x.userId : null, 'partyId' in x ? x.partyId : null, ++pos],
        );
      } catch (e) {
        if (isPgError(e, '23503')) throw invalid('cts_recipient_unknown', 'A recipient does not exist');
        if (isPgError(e, '23505')) throw invalid('cts_recipient_duplicate', 'A recipient is listed twice');
        throw e;
      }
    }
  }

  /**
   * Records how an external party's copy of a sent outgoing memo went out (email, by hand, post,
   * courier). When every party has it and every internal copy is done, the memo closes.
   */
  async dispatch(id: string, input: unknown): Promise<MemoView> {
    const p = parseBody(dispatchInput, input ?? {});
    const { tenantId, userId } = currentDbContext();
    const tx = currentTx();
    const r = await this.row(id);
    if (r.direction !== 'outgoing') throw conflict('cts_not_outgoing', 'Only outgoing memos are dispatched to external parties');
    if (r.cts_state !== 'sent' && r.cts_state !== 'closed') throw conflict('cts_not_sent', 'The memo is dispatched once it is approved and sent');
    if (r.opened_by !== userId && !(await this.isClerk())) throw forbidden('cts_not_dispatcher', 'Only the author or a correspondence clerk records the dispatch');
    const u = await tx.query(
      `UPDATE app.cts_recipient SET dispatched_at = coalesce($4::timestamptz, now()), dispatch_method = $5, dispatch_note = $6, dispatched_by = $7
        WHERE tenant_id = $1 AND correspondence_id = $2 AND party_id = $3`,
      [tenantId, id, p.partyId, p.at ?? null, p.method, p.note, userId],
    );
    if (!u.rowCount) throw notFound('Party on this memo');
    await this.closeIfDelivered(id);
    return this.view(id);
  }

  /** A sent memo closes once every party has its copy and every internal copy is done. */
  private async closeIfDelivered(id: string): Promise<void> {
    const { tenantId } = currentDbContext();
    const tx = currentTx();
    const open = await tx.query(
      `SELECT 1 FROM app.cts_recipient r WHERE r.tenant_id = $1 AND r.correspondence_id = $2 AND r.party_id IS NOT NULL AND r.dispatched_at IS NULL
       UNION ALL
       SELECT 1 FROM app.cts_delivery d JOIN app.task t ON t.tenant_id = d.tenant_id AND t.id = d.id
        WHERE d.tenant_id = $1 AND d.correspondence_id = $2 AND t.closed_at IS NULL LIMIT 1`,
      [tenantId, id],
    );
    if (open.rowCount) return;
    const c = await tx.query(`UPDATE app.cts_correspondence SET cts_state = 'closed' WHERE tenant_id = $1 AND id = $2 AND cts_state = 'sent'`, [tenantId, id]);
    if (c.rowCount) await tx.query(`UPDATE app.task SET state = 'closed' WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL`, [tenantId, id]);
  }

  /**
   * Registers a letter that came in from an external party: their reference and date, the
   * subject, and the departments or people it goes to. It is sent on at once (no approval):
   * it gets IN/YEAR/COUNTER and a delivery task per recipient. The scan is attached afterwards.
   */
  async registerIncoming(input: unknown): Promise<MemoView> {
    const p = parseBody(incomingInput, input ?? {});
    if (!(await this.isClerk())) throw forbidden('cts_registrar_required', 'Only the incoming mail clerk registers incoming letters');
    const { tenantId, userId, companyIds } = currentDbContext();
    const tx = currentTx();
    const party = await tx.query(`SELECT 1 FROM app.cts_party WHERE tenant_id = $1 AND id = $2 AND active`, [tenantId, p.partyId]);
    if (!party.rowCount) throw invalid('cts_party_unknown', 'That external party does not exist or is switched off');
    const company = companyIds?.[0];
    if (!company) throw forbidden('no_company', 'You belong to no company');
    const t = await tx.query<{ id: string }>(
      `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, priority, short_description)
       VALUES ($1, $2, 'cts_correspondence', $3, 'draft', $4, $5) RETURNING id`,
      [tenantId, company, userId, p.priority, p.subject],
    );
    const id = t.rows[0]!.id;
    await tx.query(
      `INSERT INTO app.cts_correspondence (tenant_id, id, direction, form_data, cts_state, classification, from_party_id, external_ref, external_date, due_at, tags)
       VALUES ($1, $2, 'incoming', jsonb_build_object('subject', $3::text), 'draft', $4, $5, $6, $7, $8, $9)`,
      [tenantId, id, p.subject, p.classification, p.partyId, p.externalRef, p.externalDate, p.dueAt, [...new Set(p.tags)]],
    );
    const key = (x: Target) => ('unitId' in x ? `u:${x.unitId}` : `p:${'userId' in x ? x.userId : ''}`);
    const toKeys = new Set(p.to.map(key));
    if (p.cc.some((x) => toKeys.has(key(x)))) throw invalid('cts_cc_duplicate', 'Someone cannot be both a recipient and in CC');
    await this.insertRecipients(id, [...p.to.map((x) => ['to', x] as [string, Target]), ...p.cc.map((x) => ['cc', x] as [string, Target])]);
    // Out of draft: with no approval flow the CTS lifecycle sends it on (reference, deliveries).
    await tx.query(`UPDATE app.task SET state = 'open' WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return this.view(id);
  }

  /** Correspondence clerks register incoming letters and record dispatches for anyone. */
  private async isClerk(): Promise<boolean> {
    const { rows } = await currentTx().query<{ ok: boolean }>(`SELECT app.ctx_has_role('cts.registrar') OR app.ctx_has_role('cts.admin') AS ok`);
    return rows[0]?.ok ?? false;
  }

  /**
   * The file as Word opens it for editing: the details set on the memo page are written in (Word
   * shows them read-only above the body); when Word saves, they go back to placeholders.
   */
  async wordFile(id: string): Promise<{
    fileName: string;
    data: Buffer;
    sha256: string;
    createdAt: Date;
  }> {
    const file = await this.word.file(id);
    const values = this.values(await this.view(id), detectLanguage(file.data));
    const data = Buffer.from(renderDocx(file.data, values));
    return {
      ...file,
      data,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
  }

  /**
   * The preview (and later the sent PDF): the current Word file, or a given version, with the
   * details filled in and the approvals so far; null when no PDF converter is installed.
   */
  async preview(id: string, versionNo?: number): Promise<Buffer | null> {
    const memo = await this.view(id);
    const file = await this.word.file(id, versionNo);
    const lang = detectLanguage(file.data);
    const values = this.values(memo, lang);
    // A version made at an approval prints the approvals as they were then.
    const table = await this.signatures(id, lang, file.approvals ?? undefined);
    // Once sent, the memo carries its verification QR code.
    const code = memo.referenceNo ? await this.verifyCode(id) : null;
    const key = createHash('sha256')
      .update(file.sha256)
      .update(JSON.stringify(values))
      .update(JSON.stringify(table ?? null))
      .update(code ?? '')
      .digest('hex');
    const cached = this.previews.get(key);
    if (cached) return cached;
    // At the foot of the page, under the approvals table: the preparer's name. The QR code is kept
    // off the page until a place for it is chosen (the verify page and its code still work).
    const ar = lang === 'ar';
    const preparer = values.author;
    const qr =
      PRINT_VERIFY_QR && code
        ? {
            png: await qrPng(verifyUrl(this.portalUrl, code)),
            caption: ar ? `امسح للتحقق · ${memo.referenceNo}` : `Scan to verify · ${memo.referenceNo}`,
          }
        : undefined;
    const filled = renderDocx(file.data, values, table);
    // A template that prints the preparer itself ({{author}}, e.g. in its footer) gets no second line.
    const ownPreparer = readPlaceholders(file.data).includes('author');
    const docx =
      ownPreparer && !qr
        ? filled
        : withMemoFooter(
            filled,
            {
              preparedBy: ownPreparer ? '' : `${ar ? 'إعداد' : 'Prepared by'}: ${preparer}`,
              qr,
            },
            ar,
          );
    const pdf = await this.toPdf(docx);
    if (pdf) {
      this.previews.set(key, pdf);
      if (this.previews.size > CACHE_SIZE) this.previews.delete(this.previews.keys().next().value!);
    }
    return pdf;
  }

  /**
   * Studio > Memo templates: the template as a PDF with each bookmark's number and mapped field
   * written in (the mapping being edited, before it is saved); null when no PDF converter is installed.
   */
  async templatePreview(templateId: string, input: unknown): Promise<Buffer | null> {
    const a = parseBody(
      z
        .object({
          fieldMap: z.record(z.string().min(1).max(80), z.enum(MEMO_FIELDS)).default({}),
          focus: z.string().max(80).optional(),
          lang: z.enum(['ar', 'en']).default('en'),
        })
        .strict(),
      input ?? {},
    );
    const file = await this.word.templateFile(templateId);
    const key = createHash('sha256').update(file.data).update(JSON.stringify(a)).digest('hex');
    const cached = this.previews.get(key);
    if (cached) return cached;
    const pdf = await this.toPdf(Buffer.from(mappingPreview(file.data, cleanMap(a.fieldMap), a.lang, a.focus)));
    if (pdf) {
      this.previews.set(key, pdf);
      if (this.previews.size > CACHE_SIZE) this.previews.delete(this.previews.keys().next().value!);
    }
    return pdf;
  }

  /**
   * The approval route the Studio defines for this memo's service, as it would run for its author:
   * each stage with who would approve. Shown before sending so the author can see (and pick) it.
   */
  async route(id: string, workflowVersionId?: string): Promise<{ key: string; name: string; nameAr: string | null; approvers: string[] }[]> {
    const memo = await this.row(id);
    const own = await this.ownFlow(id);
    // A flow picked from the offered list; otherwise the memo service's own.
    const picked = workflowVersionId ? (await this.workflows(id)).find((w) => w.versionId === workflowVersionId) : undefined;
    const flowId = picked?.versionId ?? own;
    const flow = flowId ? await this.approvals.getDefinitionVersion(flowId) : null;
    if (!flow) return [];
    const run = await this.approvals.dryRun(flow.spec, memo.opened_by ?? currentDbContext().userId!, memo.form_data ?? {});
    return run.stages
      .filter((s) => s.applies)
      .map((s) => ({
        key: s.key,
        name: s.name,
        nameAr: s.nameAr ?? null,
        approvers: s.approvers,
      }));
  }

  /** The memo service's own approval flow (a definition version), if it has one. */
  private async ownFlow(id: string): Promise<string | null> {
    const { rows } = await currentTx().query<{ sv: string | null }>(
      `SELECT service_version_id AS sv FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`,
      [currentDbContext().tenantId, id],
    );
    return rows[0]?.sv ? (await this.catalog.getVersion(rows[0].sv)).approvalDefinitionVersionId : null;
  }

  /**
   * The approval workflows an author can pick for this memo: the memo service's own flow and the
   * flows published in the Studio's Correspondence app (or shared), with their stages.
   */
  async workflows(id: string): Promise<{ versionId: string; name: string; own: boolean; stages: { key: string; name: string; nameAr: string | null }[] }[]> {
    const own = await this.ownFlow(id);
    const flows = await this.approvals.publishedFlows('cts');
    const out = flows.map((f) => ({ versionId: f.versionId, name: f.name, own: f.versionId === own, stages: f.stages }));
    if (own && !out.some((f) => f.own)) {
      const v = await this.approvals.getDefinitionVersion(own);
      if (v) out.unshift({ versionId: own, name: v.name, own: true, stages: (v.spec.stages ?? []).map((st) => ({ key: st.key, name: st.name, nameAr: st.nameAr ?? null })) });
    }
    return out.sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
  }

  // ------------------------------------------------------------------ internals

  private values(m: MemoView, lang: 'ar' | 'en'): Record<string, string> {
    const ar = lang === 'ar';
    const name = (x: { name: string | null; nameAr: string | null }) => (ar && x.nameAr) || x.name || '';
    const date = new Intl.DateTimeFormat(ar ? 'ar-AE-u-nu-latn' : 'en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${m.documentDate}T00:00:00Z`));
    const to = m.recipients.filter((r) => r.kind === 'to').map(name);
    const designated = m.recipients.find((r) => r.kind === 'designated');
    return {
      from: name(m.from),
      to: to.join(ar ? '، ' : ', '),
      designated: designated ? name(designated) : '',
      subject: m.subject,
      date,
      // Until the first approval gives it its counter: the fixed part, with the counter left blank.
      reference:
        m.referenceNo ??
        (m.direction === 'outgoing'
          ? `\u200eOUT/${m.documentDate.slice(0, 4)}/____\u200e`
          : m.from.shortCode
            ? `\u200e${m.from.shortCode}/${m.documentDate.slice(0, 4)}/____\u200e`
            : ''),
      author: m.author.name,
      author_department: name(m.from),
      classification:
        {
          normal: ar ? 'عادي' : 'Normal',
          confidential: ar ? 'سري' : 'Confidential',
          restricted: ar ? 'محدود' : 'Restricted',
        }[m.classification] ?? '',
    };
  }

  /** The memo's verification QR (its public verify page), once it is sent: { url, image } (a PNG data URL). */
  async qr(id: string): Promise<{ url: string; image: string }> {
    await this.row(id);
    const code = await this.verifyCode(id);
    if (!code) throw conflict('cts_not_sent', 'The QR code is given when the memo is sent');
    const url = verifyUrl(this.portalUrl, code);
    return { url, image: `data:image/png;base64,${(await qrPng(url)).toString('base64')}` };
  }

  private async verifyCode(id: string): Promise<string | null> {
    const { rows } = await currentTx().query<{ verify_code: string | null }>(
      `SELECT verify_code FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`,
      [currentDbContext().tenantId, id],
    );
    return rows[0]?.verify_code ?? null;
  }

  /** The approvals table: only those who approved, in order (the preparer is at the foot, not in it). */
  private async signatures(id: string, lang: 'ar' | 'en', asOf?: { userId: string; decidedAt: string }[]): Promise<SignatureTable | undefined> {
    // A given version's own approvals; else, once sent, the approvals frozen on the memo; before that, the approval as it stands.
    const frozen = asOf
      ? { rows: [{ approvals: asOf }] }
      : await currentTx().query<{
          approvals: { userId: string; decidedAt: string }[] | null;
        }>(`SELECT approvals FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2`, [currentDbContext().tenantId, id]);
    const approved = oneSignatureEach(
      frozen.rows[0]?.approvals?.map((x) => ({ actor_id: x.userId, decided_at: x.decidedAt })) ??
        ((await this.approvals.forTask(id).catch(() => null))?.decisions ?? [])
          .filter((d) => d.decision === 'approve')
          .map((d) => ({ actor_id: d.actor_id, decided_at: d.decided_at.toISOString() })),
    );
    if (approved.length === 0) return undefined;
    const ar = lang === 'ar';
    const { tenantId } = currentDbContext();
    const people = await currentTx().query<{
      id: string;
      display_name: string;
      unit: string | null;
      unit_ar: string | null;
    }>(
      `SELECT u.id, u.display_name, o.name AS unit, o.name_ar AS unit_ar FROM app.app_user u
         LEFT JOIN app.org_unit o ON o.tenant_id = u.tenant_id AND o.id = u.org_unit_id
        WHERE u.tenant_id = $1 AND u.id = ANY($2::uuid[])`,
      [tenantId, approved.map((d) => d.actor_id)],
    );
    const by = new Map(people.rows.map((p) => [p.id, p]));
    const tz = 'Asia/Dubai';
    const fmt = (d: Date, o: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(ar ? 'ar-AE-u-nu-latn' : 'en-GB', {
        ...o,
        timeZone: tz,
      }).format(d);
    return {
      rtl: ar,
      title: ar ? 'الاعتمادات' : 'Approvals',
      columns: ar
        ? { name: 'الاسم', department: 'الإدارة', signedAt: 'التاريخ والوقت' }
        : { name: 'Name', department: 'Department', signedAt: 'Date and time' },
      rows: approved.map((d) => {
        const p = by.get(d.actor_id);
        return {
          stage: '',
          name: p?.display_name ?? '',
          department: (ar && p?.unit_ar) || p?.unit || '',
          date: fmt(new Date(d.decided_at), {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          }),
          time: fmt(new Date(d.decided_at), {
            hour: '2-digit',
            minute: '2-digit',
          }),
        };
      }),
      empty: '',
      // About 1 cm between the table and the page's foot, so it does not sit on the footer.
      lift: 567,
    };
  }

  /**
   * Transfer without an approval workflow (Transfer, or Sign & transfer): the author sends the
   * draft straight to the people chosen (and copies), each of whom gets it in their inbox, under
   * the memo's official reference. The memo is sent at once; the purpose and comment go with it.
   */
  async transfer(id: string, input: unknown): Promise<MemoView> {
    const target = z.union([z.object({ unitId: z.string().uuid() }).strict(), z.object({ userId: z.string().uuid() }).strict()]);
    const a = parseBody(
      z
        .object({
          people: z.array(z.string().uuid()).min(1).max(50),
          cc: z.array(target).max(50).default([]),
          purpose: z.enum(['action', 'info', 'signature', 'review']).default('action'),
          comment: z.string().trim().max(2000).optional(),
        })
        .strict(),
      input ?? {},
    );
    const r = await this.row(id);
    const { tenantId, userId } = currentDbContext();
    if (r.opened_by !== userId) throw forbidden('cts_not_author', 'Only the author transfers the memo');
    if (r.cts_state !== 'draft') throw conflict('cts_not_draft', 'Only a draft is transferred; this memo is already on its way');
    const subject = typeof r.form_data.subject === 'string' ? r.form_data.subject.trim() : '';
    if (!subject) throw invalid('cts_subject_required', 'Write the subject first');
    const tx = currentTx();
    await tx.query(`UPDATE app.task SET short_description = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, id, subject.slice(0, 160)]);
    // Lock the letter: a double click transfers once.
    await tx.query(`SELECT 1 FROM app.cts_correspondence WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    const existing = await tx.query<{
      kind: string;
      user_id: string | null;
      unit_id: string | null;
      position: number;
    }>(`SELECT kind, user_id, unit_id, position FROM app.cts_recipient WHERE tenant_id = $1 AND correspondence_id = $2`, [tenantId, id]);
    let pos = Math.max(0, ...existing.rows.map((x) => x.position));
    const has = (kind: string, t: { unitId?: string; userId?: string }) =>
      existing.rows.some((x) => x.kind === kind && ((t.userId && x.user_id === t.userId) || (t.unitId && x.unit_id === t.unitId)));
    // "For information" goes as a copy; the other purposes ask them to act.
    const main = a.purpose === 'info' ? 'cc' : 'to';
    const add = [...a.people.map((u) => [main, { userId: u }] as const), ...a.cc.map((c) => ['cc', c] as const)];
    for (const [kind, t] of add) {
      if (has(kind, t) || ('userId' in t && t.userId === userId)) continue;
      await tx.query(`INSERT INTO app.cts_recipient (tenant_id, correspondence_id, kind, unit_id, user_id, position) VALUES ($1, $2, $3, $4, $5, $6)`, [
        tenantId,
        id,
        kind,
        'unitId' in t ? t.unitId : null,
        'userId' in t ? t.userId : null,
        ++pos,
      ]);
      existing.rows.push({
        kind,
        user_id: 'userId' in t ? t.userId : null,
        unit_id: 'unitId' in t ? t.unitId : null,
        position: pos,
      });
    }
    await tx.query(
      `UPDATE app.cts_correspondence SET form_data = form_data || jsonb_build_object('transfer', jsonb_build_object('purpose', $3::text, 'comment', $4::text, 'by', $5::text, 'at', now()))
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, a.purpose, a.comment ?? '', userId],
    );
    await this.journal(id, 'transfer', { people: a.people, purpose: a.purpose, note: a.comment ?? '' });
    // Out of draft without an approval: the memo's lifecycle gives the reference and delivers it now.
    await tx.query(`UPDATE app.task SET state = 'open' WHERE tenant_id = $1 AND id = $2 AND state = 'draft'`, [tenantId, id]);
    return this.view(id);
  }

  /** One line in the memo's journal, in the signed-in person's name (row-level security checks they read the memo). */
  async journal(id: string, kind: JournalKind, e: { people?: string[]; purpose?: string; stageKey?: string; note?: string } = {}): Promise<void> {
    const { tenantId, userId } = currentDbContext();
    await currentTx().query(
      `INSERT INTO app.cts_event (tenant_id, correspondence_id, kind, actor_id, people, purpose, stage_key, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [tenantId, id, kind, userId, e.people ?? [], e.purpose ?? null, e.stageKey ?? null, e.note ?? ''],
    );
  }

  /**
   * An action from the bar beside a decision, kept on the memo's record: a copy for information or a
   * question to people (they can read the memo from then on), a reminder to whoever holds it, or
   * "complete" for one's own part. { kind, people?, note?, stageKey? }
   */
  async act(id: string, input: unknown): Promise<MemoHistory> {
    const a = parseBody(actInput, input ?? {});
    const r = await this.row(id);
    const { userId } = currentDbContext();
    if (r.cts_state === 'draft') throw conflict('cts_not_sent', 'Send the memo first');
    const heads = a.units.length
      ? (
          await currentTx().query<{ head: string }>(
            `SELECT (WITH RECURSIVE up AS (
                       SELECT o.id, o.parent_id, o.head_user_id, 1 AS depth FROM app.org_unit o WHERE o.tenant_id = $1 AND o.id = u.id
                       UNION ALL
                       SELECT o.id, o.parent_id, o.head_user_id, up.depth + 1 FROM app.org_unit o JOIN up ON o.tenant_id = $1 AND o.id = up.parent_id)
                     SELECT up.head_user_id FROM up JOIN app.app_user h ON h.tenant_id = $1 AND h.id = up.head_user_id AND h.active
                      ORDER BY up.depth LIMIT 1) AS head
               FROM unnest($2::uuid[]) AS u(id)`,
            [currentDbContext().tenantId, a.units],
          )
        ).rows.flatMap((x) => (x.head ? [x.head] : []))
      : [];
    // A reminder may be to oneself (a date to come back to it); the others go to other people.
    const people = [...new Set([...a.people, ...heads])].filter((u) => a.kind === 'remind' || u !== userId);
    if (a.kind !== 'complete' && !people.length) throw invalid('cts_people_required', 'Pick at least one person');
    if (a.kind === 'consult' && !a.note) throw invalid('cts_question_required', 'Write the question');
    await this.journal(id, a.kind, { people: a.kind === 'complete' ? [] : people, stageKey: a.stageKey, note: a.note ?? '' });
    return this.history(id);
  }

  /** The memo's whole record for its tracking: every approval round, its copies, the journal, who opened it when. */
  async history(id: string): Promise<MemoHistory> {
    const { tenantId } = currentDbContext();
    const { rows } = await currentTx().query<{ h: MemoHistory | null }>(`SELECT app.cts_history($1, $2) AS h`, [tenantId, id]);
    if (!rows[0]?.h) throw notFound('Letter');
    return rows[0].h;
  }

  /**
   * Memos and cases to link, found by any part of their number, official reference or title
   * ("0012", "SAL/2026", "budget"). Only what the person may open (row-level security).
   */
  async linkSearch(rawQuery: string, memoId?: string): Promise<{ id: string; number: string; sysClassName: string; shortDescription: string }[]> {
    const q = (rawQuery ?? '').trim().slice(0, 100);
    if (q.length < 2) return [];
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const { rows } = await currentTx().query<{
      id: string;
      number: string | null;
      reference_no: string | null;
      sys_class_name: string;
      short_description: string;
    }>(
      `SELECT t.id, t.number, c.reference_no, t.sys_class_name, t.short_description
         FROM app.task t LEFT JOIN app.cts_correspondence c ON c.tenant_id = t.tenant_id AND c.id = t.id
        WHERE t.tenant_id = $1 AND t.sys_class_name <> 'cts_delivery' AND ($3::uuid IS NULL OR t.id <> $3)
          AND (t.number ILIKE $2 OR t.short_description ILIKE $2 OR c.reference_no ILIKE $2)
        ORDER BY t.created_at DESC, t.id DESC LIMIT 8`,
      [currentDbContext().tenantId, like, memoId ?? null],
    );
    return rows.map((r) => ({ id: r.id, number: r.reference_no ?? r.number ?? '', sysClassName: r.sys_class_name, shortDescription: r.short_description }));
  }

  /**
   * Memos and cases linked to this memo, both ways (linked here, or linking here from another
   * memo): those the caller can open. A memo the caller only received shows from its copy's task.
   */
  async links(id: string): Promise<LinkView[]> {
    await this.row(id);
    const { rows } = await currentTx().query<{
      id: string;
      dir: 'to' | 'from';
      created_by: string;
      created_at: Date;
      number: string | null;
      state: string | null;
      cts_state: string | null;
      short_description: string | null;
      sys_class_name: string | null;
      memo: boolean;
      reference_no: string | null;
    }>(
      `WITH l AS (
         SELECT linked_task_id AS id, 'to' AS dir, created_by, created_at FROM app.cts_link WHERE tenant_id = $1 AND correspondence_id = $2
         UNION ALL
         SELECT correspondence_id, 'from', created_by, created_at FROM app.cts_link WHERE tenant_id = $1 AND linked_task_id = $2)
       SELECT l.id, l.dir, l.created_by, l.created_at, coalesce(t.number, dv.number) AS number, coalesce(t.state, c.cts_state) AS state, c.cts_state,
              coalesce(t.short_description, dv.short_description) AS short_description, t.sys_class_name, c.id IS NOT NULL AS memo, c.reference_no
         FROM l
         LEFT JOIN app.task t ON t.tenant_id = $1 AND t.id = l.id AND t.deleted_at IS NULL
         LEFT JOIN app.cts_correspondence c ON c.tenant_id = $1 AND c.id = l.id
         LEFT JOIN LATERAL (
           SELECT dt.number, dt.short_description FROM app.cts_delivery d JOIN app.task dt ON dt.tenant_id = d.tenant_id AND dt.id = d.id
            WHERE d.tenant_id = $1 AND d.correspondence_id = c.id LIMIT 1) dv ON t.id IS NULL AND c.id IS NOT NULL
        WHERE t.id IS NOT NULL OR c.id IS NOT NULL
        ORDER BY l.created_at`,
      [currentDbContext().tenantId, id],
    );
    const names = await this.names([...new Set(rows.map((r) => r.created_by))]);
    // A link made both ways shows once.
    const seen = new Set<string>();
    return rows
      .filter((r) => !seen.has(r.id) && seen.add(r.id))
      .map((r) => ({
        taskId: r.id,
        kind: r.memo ? 'memo' : 'case',
        direction: r.dir,
        number: r.number,
        referenceNo: r.reference_no,
        title: r.short_description ?? '',
        state: r.cts_state ?? r.state ?? '',
        linkedBy: names.get(r.created_by) ?? '',
        linkedAt: r.created_at.toISOString(),
      }));
  }

  /** Links a memo or case the caller can open (a received copy links its memo). Linking twice is fine. */
  async addLink(id: string, input: unknown): Promise<LinkView[]> {
    const { taskId } = parseBody(z.object({ taskId: z.string().uuid() }).strict(), input ?? {});
    const memo = await this.row(id);
    const { tenantId, userId } = currentDbContext();
    // Linking another memo or case is the author's: approvers and readers see the links only.
    if (memo.opened_by !== userId) throw forbidden('cts_link_author_only', "Only the memo's author links other memos or cases");
    const { rows } = await currentTx().query<{ id: string }>(
      `SELECT coalesce(d.correspondence_id, t.id, c.id) AS id
         FROM (SELECT $2::uuid AS id) x
         LEFT JOIN app.task t ON t.tenant_id = $1 AND t.id = x.id AND t.deleted_at IS NULL
         LEFT JOIN app.cts_delivery d ON d.tenant_id = $1 AND d.id = x.id
         LEFT JOIN app.cts_correspondence c ON c.tenant_id = $1 AND c.id = x.id
        WHERE t.id IS NOT NULL OR c.id IS NOT NULL`,
      [tenantId, taskId],
    );
    const target = rows[0]?.id;
    if (!target) throw notFound('Memo or case');
    if (target === id) throw invalid('cts_link_self', 'A memo cannot be linked to itself');
    await currentTx().query(
      `INSERT INTO app.cts_link (tenant_id, correspondence_id, linked_task_id, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [tenantId, id, target, userId],
    );
    return this.links(id);
  }

  /** Removes a link made here: by whoever made it, or the memo's author. */
  async removeLink(id: string, taskId: string): Promise<LinkView[]> {
    const r = await this.row(id);
    const { tenantId, userId } = currentDbContext();
    const { rowCount } = await currentTx().query(
      `DELETE FROM app.cts_link WHERE tenant_id = $1 AND correspondence_id = $2 AND linked_task_id = $3 AND (created_by = $4 OR $5)`,
      [tenantId, id, taskId, userId, r.opened_by === userId],
    );
    if (!rowCount) throw forbidden('cts_link_not_yours', "Only who made the link, or the memo's author, removes it");
    return this.links(id);
  }

  private async row(id: string): Promise<LetterRow> {
    const { tenantId } = currentDbContext();
    const { rows } = await currentTx().query<LetterRow>(
      `SELECT c.id, coalesce(t.number, dv.number) AS number, coalesce(t.state, dv.state) AS state, coalesce(t.priority, dv.priority) AS priority, coalesce(t.short_description, dv.short_description) AS short_description,
              coalesce(t.opened_by, dv.opened_by) AS opened_by, coalesce(t.created_at, c.created_at) AS created_at,
              c.direction, c.cts_state, c.classification, c.document_date::text AS document_date, c.due_at, c.tags, c.reference_no, c.workflow_version_id,
              c.form_data, c.from_unit_id, o.name AS unit_name, o.name_ar AS unit_name_ar, o.short_code AS unit_short_code,
              c.from_party_id, fp.name AS party_name, fp.name_ar AS party_name_ar, c.external_ref, c.external_date::text AS external_date
         FROM app.cts_correspondence c
         LEFT JOIN app.task t ON t.tenant_id = c.tenant_id AND t.id = c.id
         LEFT JOIN app.org_unit o ON o.tenant_id = c.tenant_id AND o.id = c.from_unit_id
         LEFT JOIN app.cts_party fp ON fp.tenant_id = c.tenant_id AND fp.id = c.from_party_id
         -- Whoever reads the memo but cannot list its task (a recipient, CC while it is approved, a copy,
         -- the mail clerk) gets its author, priority and subject through the module's own function.
         LEFT JOIN LATERAL app.cts_letter_task(c.tenant_id, c.id) dv ON t.id IS NULL
        WHERE c.tenant_id = $1 AND c.id = $2`,
      [tenantId, id],
    );
    if (!rows[0]) throw notFound('Letter');
    return {
      ...rows[0],
      state: rows[0].state ?? rows[0].cts_state,
      priority: rows[0].priority ?? 4,
      short_description: rows[0].short_description ?? '',
    };
  }

  private async recipients(id: string): Promise<RecipientView[]> {
    const { rows } = await currentTx().query<{
      kind: RecipientView['kind'];
      unit_id: string | null;
      user_id: string | null;
      party_id: string | null;
      name: string | null;
      name_ar: string | null;
      read_at: Date | null;
      done_at: Date | null;
      dispatched_at: Date | null;
      dispatch_method: string | null;
      dispatch_note: string;
      dispatcher: string | null;
    }>(
      `SELECT r.kind, r.unit_id, r.user_id, r.party_id,
              coalesce(o.name, u.display_name, p.name) AS name, coalesce(o.name_ar, p.name_ar) AS name_ar, d.read_at, d.done_at,
              r.dispatched_at, r.dispatch_method, r.dispatch_note, du.display_name AS dispatcher
         FROM app.cts_recipient r
         LEFT JOIN app.app_user du ON du.tenant_id = r.tenant_id AND du.id = r.dispatched_by
         LEFT JOIN app.org_unit o ON o.tenant_id = r.tenant_id AND o.id = r.unit_id
         LEFT JOIN app.app_user u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
         LEFT JOIN app.cts_party p ON p.tenant_id = r.tenant_id AND p.id = r.party_id
         LEFT JOIN app.cts_delivery d ON d.tenant_id = r.tenant_id AND d.id = r.delivery_id
        WHERE r.tenant_id = $1 AND r.correspondence_id = $2 ORDER BY r.position`,
      [currentDbContext().tenantId, id],
    );
    return rows.map((r) => ({
      kind: r.kind,
      unitId: r.unit_id,
      userId: r.user_id,
      partyId: r.party_id,
      name: r.name ?? '',
      nameAr: r.name_ar,
      readAt: r.read_at?.toISOString() ?? null,
      doneAt: r.done_at?.toISOString() ?? null,
      dispatch:
        r.dispatched_at && r.dispatch_method
          ? { at: r.dispatched_at.toISOString(), method: r.dispatch_method, note: r.dispatch_note, byName: r.dispatcher ?? '' }
          : null,
    }));
  }

  private async names(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const { rows } = await currentTx().query<{
      id: string;
      display_name: string;
    }>(`SELECT id, display_name FROM app.app_user WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [currentDbContext().tenantId, [...new Set(ids)]]);
    return new Map(rows.map((r) => [r.id, r.display_name]));
  }
}
