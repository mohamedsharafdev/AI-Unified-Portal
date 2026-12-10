import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { forbidden, invalid, notFound } from '../shared/errors/domain-error';

export const SUPPORTED_LOCALES = ['en', 'ar'] as const;
export const preferencesInput = z.object({ locale: z.enum(SUPPORTED_LOCALES) }).strict();

export interface Me {
  id: string;
  displayName: string;
  email: string;
  locale: string;
  companies: { id: string; code: string; name: string }[];
  groups: { id: string; name: string }[];
  roles: string[];
}

export interface DirectoryUser {
  id: string;
  displayName: string;
  email: string;
}

/** The signed-in user's profile and the tenant directory used by people pickers. */
@Injectable()
export class ProfileService {
  async me(): Promise<Me> {
    const tx = currentTx();
    const { tenantId, userId, companyIds, groupIds, roles } = userCtx();
    const u = await tx.query<{ id: string; display_name: string; email: string; locale: string }>(
      `SELECT id, display_name, email, locale FROM app.app_user WHERE tenant_id = $1 AND id = $2`,
      [tenantId, userId],
    );
    if (!u.rows[0]) throw notFound('User');
    const companies = await tx.query<{ id: string; code: string; name: string }>(
      `SELECT id, code, name FROM app.company WHERE tenant_id = $1 AND id = ANY ($2::uuid[]) AND active ORDER BY name`,
      [tenantId, companyIds],
    );
    const groups = await tx.query<{ id: string; name: string }>(
      `SELECT id, name FROM app.app_group WHERE tenant_id = $1 AND id = ANY ($2::uuid[]) AND active ORDER BY name`,
      [tenantId, groupIds],
    );
    const r = u.rows[0];
    return {
      id: r.id,
      displayName: r.display_name,
      email: r.email,
      locale: r.locale,
      companies: companies.rows,
      groups: groups.rows,
      roles: [...roles].sort(),
    };
  }

  async setPreferences(input: unknown): Promise<Me> {
    const p = preferencesInput.safeParse(input);
    if (!p.success) throw invalid('preferences_invalid', 'Preferences are not valid', p.error.issues);
    try {
      await currentTx().query(`SELECT app.set_my_preferences($1)`, [p.data.locale]);
    } catch (e) {
      if (isPgError(e, '42501')) throw forbidden('user_required', 'Sign in to change preferences');
      throw e;
    }
    return this.me();
  }

  /** Active users of the tenant whose name or email contains q. At most 20, best matches first. */
  async directory(q: string, limit = 20): Promise<DirectoryUser[]> {
    const text = (q ?? '').trim();
    if (text.length < 2) throw invalid('query_too_short', 'Type at least 2 characters');
    if (text.length > 100) throw invalid('query_too_long', 'Search text is limited to 100 characters');
    const { tenantId } = userCtx();
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const { rows } = await currentTx().query<{ id: string; display_name: string; email: string }>(
      `SELECT id, display_name, email FROM app.app_user
        WHERE tenant_id = $1 AND active AND NOT is_system AND (display_name || ' ' || email) ILIKE $2
        ORDER BY similarity(display_name || ' ' || email, $3) DESC, display_name, id
        LIMIT $4`,
      [tenantId, like, text, Math.min(Math.max(Math.trunc(limit) || 20, 1), 50)],
    );
    return rows.map((r) => ({ id: r.id, displayName: r.display_name, email: r.email }));
  }

  /** Names for user ids shown in lists and timelines (requester, approvers, delegates). Unknown ids are left out. */
  async groups(): Promise<{ id: string; name: string; externalId: string | null; members: number }[]> {
    const { tenantId } = userCtx();
    const { rows } = await currentTx().query<{ id: string; name: string; external_id: string | null; members: number }>(
      `SELECT g.id, g.name, g.external_id,
              (SELECT count(*)::int FROM app.app_group_member m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id) AS members
         FROM app.app_group g WHERE g.tenant_id = $1 AND g.active ORDER BY g.name LIMIT 1000`,
      [tenantId],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, externalId: r.external_id, members: r.members }));
  }

  async usersByIds(ids: readonly string[]): Promise<DirectoryUser[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    if (unique.length > 100) throw invalid('too_many_ids', 'Ask for at most 100 users at a time');
    if (!unique.every((id) => UUID.test(id))) throw invalid('ids_invalid', 'ids must be UUIDs');
    const { tenantId } = userCtx();
    const { rows } = await currentTx().query<{ id: string; display_name: string; email: string }>(
      `SELECT id, display_name, email FROM app.app_user WHERE tenant_id = $1 AND id = ANY ($2::uuid[])`,
      [tenantId, unique],
    );
    return rows.map((r) => ({ id: r.id, displayName: r.display_name, email: r.email }));
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function userCtx() {
  const c = currentDbContext();
  if (!c.userId) throw forbidden('user_required', 'This action needs a signed-in user');
  return { tenantId: c.tenantId, userId: c.userId, companyIds: c.companyIds ?? [], groupIds: c.groupIds ?? [], roles: c.roles ?? [] };
}
