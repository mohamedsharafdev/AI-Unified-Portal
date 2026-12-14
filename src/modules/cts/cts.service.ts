import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../../platform/shared/database/request-context';
import { isPgError } from '../../platform/shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../../platform/shared/errors/domain-error';
import { parseBody } from '../../platform/shared/http/validation';
import type { CtsDirection } from './constants';

const idList = z.array(z.uuid()).max(200);

export interface CtsPartyView {
  id: string;
  name: string;
  nameAr: string | null;
  kind: string;
  shortCode: string | null;
}

export interface CtsPartyDetail extends CtsPartyView {
  email: string | null;
  contact: string;
  address: string;
  active: boolean;
  /** Letters from or to this party, so the admin sees what switching it off affects. */
  letters: number;
}

export const PARTY_KINDS = ['ministry', 'government', 'company', 'bank', 'court', 'other'] as const;
const optionalText = (max: number) => z.string().trim().max(max);
const partyInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    nameAr: z.string().trim().max(200).nullable().optional(),
    kind: z.enum(PARTY_KINDS).default('other'),
    shortCode: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(/^([A-Z][A-Z0-9-]{1,19})?$/, 'Use 2 to 20 capital letters, digits or dashes, starting with a letter'))
      .nullable()
      .optional(),
    email: z.union([z.literal(''), z.email().max(254)]).nullable().optional(),
    contact: optionalText(200).optional(),
    address: optionalText(500).optional(),
    active: z.boolean().optional(),
  })
  .strict();

/**
 * CTS reads used by the shared screens. Row-level security decides what the
 * caller sees: a letter they cannot read is simply absent from the answer.
 */
export interface CtsSummary {
  letterId: string;
  direction: CtsDirection;
  referenceNo: string | null;
  ctsState: string;
  purpose: 'action' | 'info' | null;
}

@Injectable()
export class CtsService {
  /**
   * The direction (internal, incoming, outgoing) of each given task that is a
   * letter or a letter's delivery task, for the inbox sub-filter. Other ids are left out.
   */
  async directions(ids: string[]): Promise<Record<string, CtsDirection>> {
    const parsed = idList.safeParse(ids);
    if (!parsed.success) throw invalid('invalid_ids', 'ids must be at most 200 task ids');
    if (parsed.data.length === 0) return {};
    const { rows } = await currentTx().query<{
      id: string;
      direction: CtsDirection;
    }>(
      `SELECT c.id, c.direction FROM app.cts_correspondence c
        WHERE c.tenant_id = $1 AND c.id = ANY($2::uuid[])
       UNION ALL
       SELECT d.id, c.direction FROM app.cts_delivery d
         JOIN app.cts_correspondence c ON c.tenant_id = d.tenant_id AND c.id = d.correspondence_id
        WHERE d.tenant_id = $1 AND d.id = ANY($2::uuid[])`,
      [currentDbContext().tenantId, parsed.data],
    );
    return Object.fromEntries(rows.map((r) => [r.id, r.direction]));
  }

  /**
   * What the inbox and lists show for correspondence among the given task ids: the letter it is
   * (a delivery task points to its letter), its direction, its official reference once sent,
   * its state, and for a delivery whether it came for action or for information.
   */
  async summaries(ids: string[]): Promise<Record<string, CtsSummary>> {
    const parsed = idList.safeParse(ids);
    if (!parsed.success) throw invalid('invalid_ids', 'ids must be at most 200 task ids');
    if (parsed.data.length === 0) return {};
    const { rows } = await currentTx().query<{
      id: string;
      letter_id: string;
      direction: CtsDirection;
      reference_no: string | null;
      cts_state: string;
      purpose: 'action' | 'info' | null;
    }>(
      `SELECT c.id, c.id AS letter_id, c.direction, c.reference_no, c.cts_state, NULL AS purpose FROM app.cts_correspondence c
        WHERE c.tenant_id = $1 AND c.id = ANY($2::uuid[])
       UNION ALL
       SELECT d.id, c.id, c.direction, c.reference_no, c.cts_state, d.purpose FROM app.cts_delivery d
         JOIN app.cts_correspondence c ON c.tenant_id = d.tenant_id AND c.id = d.correspondence_id
        WHERE d.tenant_id = $1 AND d.id = ANY($2::uuid[])`,
      [currentDbContext().tenantId, parsed.data],
    );
    return Object.fromEntries(
      rows.map((r) => [r.id, { letterId: r.letter_id, direction: r.direction, referenceNo: r.reference_no, ctsState: r.cts_state, purpose: r.purpose }]),
    );
  }

  /** Active external parties, for the sender and recipient pickers. */
  async parties(): Promise<CtsPartyView[]> {
    const { rows } = await currentTx().query<{
      id: string;
      name: string;
      name_ar: string | null;
      kind: string;
      short_code: string | null;
    }>(`SELECT id, name, name_ar, kind, short_code FROM app.cts_party WHERE tenant_id = $1 AND active ORDER BY name`, [currentDbContext().tenantId]);
    return rows.map((r) => ({ id: r.id, name: r.name, nameAr: r.name_ar, kind: r.kind, shortCode: r.short_code }));
  }

  /** Every party, switched off ones too, with their details: for the correspondence admin. */
  async partyList(): Promise<CtsPartyDetail[]> {
    await this.requireCtsAdmin();
    const { rows } = await currentTx().query<{
      id: string;
      name: string;
      name_ar: string | null;
      kind: string;
      short_code: string | null;
      email: string | null;
      contact: string;
      address: string;
      active: boolean;
      letters: number;
    }>(
      `SELECT p.id, p.name, p.name_ar, p.kind, p.short_code, p.email, p.contact, p.address, p.active,
coalesce(n.letters, 0) AS letters
         FROM app.cts_party p LEFT JOIN app.cts_party_usage($1) n ON n.party_id = p.id
        WHERE p.tenant_id = $1 ORDER BY p.active DESC, p.name`,
      [currentDbContext().tenantId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      nameAr: r.name_ar,
      kind: r.kind,
      shortCode: r.short_code,
      email: r.email,
      contact: r.contact,
      address: r.address,
      active: r.active,
      letters: r.letters,
    }));
  }

  /** Adds a party (id null) or changes one; a party is switched off, never deleted (letters point to it). */
  async saveParty(id: string | null, input: unknown): Promise<CtsPartyDetail> {
    const p = parseBody(id ? partyInput.partial() : partyInput, input ?? {});
    await this.requireCtsAdmin();
    const { tenantId } = currentDbContext();
    const tx = currentTx();
    const cols: [string, unknown][] = [];
    if (p.name !== undefined) cols.push(['name', p.name]);
    if (p.nameAr !== undefined) cols.push(['name_ar', p.nameAr || null]);
    if (p.kind !== undefined) cols.push(['kind', p.kind]);
    if (p.shortCode !== undefined) cols.push(['short_code', p.shortCode || null]);
    if (p.email !== undefined) cols.push(['email', p.email || null]);
    if (p.contact !== undefined) cols.push(['contact', p.contact]);
    if (p.address !== undefined) cols.push(['address', p.address]);
    if (p.active !== undefined) cols.push(['active', p.active]);
    let partyId = id;
    try {
      if (id) {
        if (cols.length) {
          const r = await tx.query(
            `UPDATE app.cts_party SET ${cols.map(([c], i) => `${c} = $${i + 3}`).join(', ')}, version = version + 1, updated_at = now()
              WHERE tenant_id = $1 AND id = $2`,
            [tenantId, id, ...cols.map(([, v]) => v)],
          );
          if (!r.rowCount) throw notFound('Party');
        }
      } else {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO app.cts_party (tenant_id, ${cols.map(([c]) => c).join(', ')}) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
          [tenantId, ...cols.map(([, v]) => v)],
        );
        partyId = r.rows[0]!.id;
      }
    } catch (e) {
      if (isPgError(e, '23505', 'cts_party_short_code_uk')) throw conflict('party_short_code_taken', 'Another party already uses this short code');
      if (isPgError(e, '23505')) throw conflict('party_name_taken', 'A party with this name already exists');
      throw e;
    }
    const saved = (await this.partyList()).find((x) => x.id === partyId);
    if (!saved) throw notFound('Party');
    return saved;
  }

  private async requireCtsAdmin(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>(`SELECT app.ctx_has_role('cts.admin') AS ok`);
    if (!rows[0]?.ok) throw forbidden('cts_admin_required', 'Only correspondence admins manage external parties');
  }

  /** Departments to send to (everyone signed in picks from these). */
  async units(): Promise<{ id: string; name: string; nameAr: string | null; shortCode: string | null; parentId: string | null; headUserId: string | null }[]> {
    const { rows } = await currentTx().query<{ id: string; name: string; name_ar: string | null; short_code: string | null; parent_id: string | null; head_user_id: string | null }>(
      `SELECT id, name, name_ar, short_code, parent_id, head_user_id FROM app.org_unit WHERE tenant_id = $1 AND active ORDER BY name`,
      [currentDbContext().tenantId],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, nameAr: r.name_ar, shortCode: r.short_code, parentId: r.parent_id, headUserId: r.head_user_id }));
  }
}
