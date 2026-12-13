import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../../platform/shared/database/request-context';
import { invalid } from '../../platform/shared/errors/domain-error';
import type { CtsDirection } from './constants';

const idList = z.array(z.uuid()).max(200);

export interface CtsPartyView {
  id: string;
  name: string;
  nameAr: string | null;
  kind: string;
}

/**
 * CTS reads used by the shared screens. Row-level security decides what the
 * caller sees: a letter they cannot read is simply absent from the answer.
 */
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

  /** Active external parties, for the sender and recipient pickers. */
  async parties(): Promise<CtsPartyView[]> {
    const { rows } = await currentTx().query<{
      id: string;
      name: string;
      name_ar: string | null;
      kind: string;
    }>(`SELECT id, name, name_ar, kind FROM app.cts_party WHERE tenant_id = $1 AND active ORDER BY name`, [currentDbContext().tenantId]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      nameAr: r.name_ar,
      kind: r.kind,
    }));
  }

  /** Departments to send to (everyone signed in picks from these). */
  async units(): Promise<{ id: string; name: string; nameAr: string | null; shortCode: string | null; parentId: string | null }[]> {
    const { rows } = await currentTx().query<{ id: string; name: string; name_ar: string | null; short_code: string | null; parent_id: string | null }>(
      `SELECT id, name, name_ar, short_code, parent_id FROM app.org_unit WHERE tenant_id = $1 AND active ORDER BY name`,
      [currentDbContext().tenantId],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, nameAr: r.name_ar, shortCode: r.short_code, parentId: r.parent_id }));
  }
}
