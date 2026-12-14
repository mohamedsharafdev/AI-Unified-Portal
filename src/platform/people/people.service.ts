import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { StudioService } from '../studio/public-api';
import { DirectorySyncService } from './directory-sync.service';
import { GRANTABLE_PLATFORM_ROLES, isCatalogRole, ROLE_CATALOG } from './role-catalog';

interface StudioAssignment {
  role: string;
  userId: string | null;
  groupId: string | null;
  appCode: string | null;
  serviceCode: string | null;
  validUntil: string;
  active: boolean;
}

const uuid = z.string().uuid();
const roleName = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, 'Use lower case words separated by dots, like finance.approver');

const placementInput = z
  .object({
    /** A unit set by hand (manual), or null for "no department"; omit to leave it. */
    orgUnitId: uuid.nullable().optional(),
    managerId: uuid.nullable().optional(),
    /** Go back to what the directory says. */
    useDirectory: z.array(z.enum(['department', 'manager'])).max(2).default([]),
  })
  .strict();
const disableInput = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
const reviewInput = z.object({ decision: z.enum(['keep', 'changed']), note: z.string().trim().max(1000).default('') }).strict();
const unitInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    nameAr: z.string().trim().max(200).nullable().optional(),
    parentId: uuid.nullable().optional(),
    headUserId: uuid.nullable().optional(),
    /** The department code as the organisation knows it (1020, FIN-01): letters, digits, . _ -, up to 20. */
    code: z
      .string()
      .trim()
      .pipe(z.string().regex(/^([A-Za-z0-9][A-Za-z0-9._-]{0,19})?$/, 'Use up to 20 letters, digits, dots, dashes or underscores'))
      .nullable()
      .optional(),
    /** Short code for reference numbers (IT/2026/0001): capitals and digits, 2 to 10. */
    shortCode: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(/^([A-Z][A-Z0-9]{1,9})?$/, 'Use 2 to 10 capital letters or digits, starting with a letter'))
      .nullable()
      .optional(),
  })
  .strict();
const unitUpdate = unitInput.partial().extend({ useDirectory: z.array(z.enum(['parent', 'head'])).max(2).default([]) }).strict();
const groupInput = z.object({ name: z.string().trim().min(1).max(200) }).strict();
const groupUpdate = z.object({ name: z.string().trim().min(1).max(200).optional(), active: z.boolean().optional() }).strict();
const memberInput = z.object({ userId: uuid }).strict();
const roleGrantInput = z
  .object({ role: roleName, userId: uuid.optional(), groupId: uuid.optional() })
  .strict()
  .refine((g) => !!g.userId !== !!g.groupId, 'Give a person or a group');
const addPersonInput = z.object({ externalId: z.string().min(1).max(200) }).strict();
const attributePath = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}(\.[A-Za-z][A-Za-z0-9_]{0,63})?$/, 'Use a directory attribute name, like mobilePhone or onPremisesExtensionAttributes.extensionAttribute1');
const profileFieldInput = z
  .object({
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-zA-Z0-9]{1,39}$/, 'Use letters and digits, starting with a small letter, like mobilePhone')
      .refine((k) => !BUILT_IN_PROFILE.includes(k), 'This name is taken by a built-in field'),
    label: z.string().trim().min(1).max(100),
    labelAr: z.string().trim().max(100).nullable().optional(),
    source: attributePath.nullable().optional(),
    edit: z.enum(['directory', 'admin']).default('directory'),
    active: z.boolean().optional(),
    position: z.number().int().min(0).max(999).optional(),
  })
  .strict()
  .refine((f) => f.edit === 'admin' || !!f.source, { message: 'A field kept by the directory needs its directory attribute', path: ['source'] });
const tryInput = z.object({ userId: uuid, sources: z.array(attributePath).min(1).max(20) }).strict();
const extraInput = z.object({ values: z.record(z.string(), z.string().trim().max(500)) }).strict();
const BUILT_IN_PROFILE = ['displayName', 'email', 'employeeId', 'department', 'branch', 'jobTitle'];

export interface ProfileFieldView {
  id: string;
  key: string;
  label: string;
  labelAr: string | null;
  source: string | null;
  edit: 'directory' | 'admin';
  active: boolean;
  position: number;
  /** People with a value, to show the mapping works. */
  filled: number;
}

export interface PersonRow {
  id: string;
  displayName: string;
  email: string;
  jobTitle: string | null;
  employeeId: string | null;
  branch: string | null;
  orgUnitId: string | null;
  orgUnitName: string | null;
  orgUnitNameAr: string | null;
  orgUnitSource: 'directory' | 'manual';
  managerId: string | null;
  managerName: string | null;
  managerSource: 'directory' | 'manual';
  active: boolean;
  disabledAt: string | null;
  disabledReason: string;
  fromDirectory: boolean;
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw invalid('people_input_invalid', r.error.issues[0]?.message ?? 'Input is not valid', r.error.issues);
  return r.data;
}

function ctx() {
  const c = currentDbContext();
  if (!c.userId) throw forbidden('user_required', 'This action needs a signed-in user');
  return { tenantId: c.tenantId, userId: c.userId };
}

const PERSON_SELECT = `
  SELECT u.id, u.display_name, u.email, u.profile, u.org_unit_id, o.name AS unit_name, o.name_ar AS unit_name_ar, u.org_unit_source,
         u.manager_id, m.display_name AS manager_name, u.manager_source, u.active, u.disabled_at, u.disabled_reason, u.directory_synced_at
    FROM app.app_user u
    LEFT JOIN app.org_unit o ON o.tenant_id = u.tenant_id AND o.id = u.org_unit_id
    LEFT JOIN app.app_user m ON m.tenant_id = u.tenant_id AND m.id = u.manager_id`;

interface PersonDb {
  id: string;
  display_name: string;
  email: string;
  profile: Record<string, string>;
  org_unit_id: string | null;
  unit_name: string | null;
  unit_name_ar: string | null;
  org_unit_source: 'directory' | 'manual';
  manager_id: string | null;
  manager_name: string | null;
  manager_source: 'directory' | 'manual';
  active: boolean;
  disabled_at: Date | null;
  disabled_reason: string;
  directory_synced_at: Date | null;
}

const toPerson = (r: PersonDb): PersonRow => ({
  id: r.id,
  displayName: r.display_name,
  email: r.email,
  jobTitle: r.profile?.jobTitle ?? null,
  employeeId: r.profile?.employeeId ?? null,
  branch: r.profile?.branch ?? null,
  orgUnitId: r.org_unit_id,
  orgUnitName: r.unit_name,
  orgUnitNameAr: r.unit_name_ar,
  orgUnitSource: r.org_unit_source,
  managerId: r.manager_id,
  managerName: r.manager_name,
  managerSource: r.manager_source,
  active: r.active,
  disabledAt: r.disabled_at?.toISOString() ?? null,
  disabledReason: r.disabled_reason,
  fromDirectory: r.directory_synced_at !== null,
});

/**
 * People administration in the Studio (tenant-wide Studio admins): people, departments,
 * groups and run-time role grants, disabling and access reviews. Studio auditors read.
 */
@Injectable()
export class PeopleService {
  constructor(
    private readonly directory: DirectorySyncService,
    private readonly studio: StudioService,
  ) {}

  // ---------------------------------------------------------------- people

  async list(filter: { q?: string; unitId?: string; status?: string }): Promise<PersonRow[]> {
    await this.requireReader();
    const { tenantId } = ctx();
    const q = (filter.q ?? '').trim().slice(0, 100);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const status = filter.status === 'disabled' ? false : filter.status === 'all' ? null : true;
    if (filter.unitId && !uuid.safeParse(filter.unitId).success) throw invalid('unit_invalid', 'unit must be a UUID');
    const { rows } = await currentTx().query<PersonDb>(
      `${PERSON_SELECT}
        WHERE u.tenant_id = $1 AND NOT u.is_system
          AND ($2::text IS NULL OR (u.display_name || ' ' || u.email || ' ' || coalesce(u.profile ->> 'employeeId', '') || ' ' || coalesce(u.profile ->> 'jobTitle', '')) ILIKE $2)
          AND ($3::uuid IS NULL OR u.org_unit_id = $3)
          AND ($4::boolean IS NULL OR u.active = $4)
        ORDER BY u.display_name, u.id LIMIT 500`,
      [tenantId, like, filter.unitId ?? null, status],
    );
    return rows.map(toPerson);
  }

  async get(id: string) {
    await this.requireReader();
    const { tenantId } = ctx();
    const tx = currentTx();
    const { rows } = await tx.query<PersonDb>(`${PERSON_SELECT} WHERE u.tenant_id = $1 AND u.id = $2 AND NOT u.is_system`, [tenantId, id]);
    if (!rows[0]) throw notFound('Person');
    const access = await this.accessOf(tenantId, id);
    const reports = await tx.query<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM app.app_user WHERE tenant_id = $1 AND manager_id = $2 AND active ORDER BY display_name LIMIT 100`,
      [tenantId, id],
    );
    const reviews = await tx.query<{ id: string; decision: string; note: string; reviewed_at: Date; reviewer_name: string }>(
      `SELECT r.id, r.decision, r.note, r.reviewed_at, u.display_name AS reviewer_name
         FROM app.access_review r JOIN app.app_user u ON u.tenant_id = r.tenant_id AND u.id = r.reviewer_id
        WHERE r.tenant_id = $1 AND r.user_id = $2 ORDER BY r.reviewed_at DESC LIMIT 20`,
      [tenantId, id],
    );
    const head = await tx.query<{ id: string | null; name: string | null }>(
      `SELECT h.id, h.display_name AS name FROM app.app_user h WHERE h.tenant_id = $1 AND h.id = app.department_head_of($1, $2)`,
      [tenantId, id],
    );
    const extra = await tx.query<{ key: string; label: string; label_ar: string | null; edit: 'directory' | 'admin'; source: string | null; value: string | null }>(
      `SELECT f.key, f.label, f.label_ar, f.edit, f.source, u.profile_extra ->> f.key AS value
         FROM app.profile_field f JOIN app.app_user u ON u.tenant_id = f.tenant_id AND u.id = $2
        WHERE f.tenant_id = $1 AND f.active ORDER BY f.position, f.label`,
      [tenantId, id],
    );
    return {
      ...toPerson(rows[0]),
      profileFields: extra.rows.map((f) => ({ key: f.key, label: f.label, labelAr: f.label_ar, edit: f.edit, source: f.source, value: f.value })),
      departmentHead: head.rows[0] ? { id: head.rows[0].id, name: head.rows[0].name } : null,
      reports: reports.rows.map((r) => ({ id: r.id, name: r.display_name })),
      ...access,
      reviews: reviews.rows.map((r) => ({ id: r.id, decision: r.decision, note: r.note, reviewedAt: r.reviewed_at.toISOString(), reviewerName: r.reviewer_name })),
    };
  }

  /** What the person can do: groups, run-time roles (direct or through a group), Studio roles. */
  private async accessOf(tenantId: string, id: string) {
    const tx = currentTx();
    const groups = await tx.query<{ id: string; name: string; external_id: string | null }>(
      `SELECT g.id, g.name, g.external_id FROM app.app_group_member m JOIN app.app_group g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
        WHERE m.tenant_id = $1 AND m.user_id = $2 AND g.active ORDER BY g.name`,
      [tenantId, id],
    );
    const roles = await tx.query<{ id: string; role: string; group_id: string | null; group_name: string | null }>(
      `SELECT r.id, r.role, r.group_id, g.name AS group_name FROM app.app_role_grant r
         LEFT JOIN app.app_group g ON g.tenant_id = r.tenant_id AND g.id = r.group_id
        WHERE r.tenant_id = $1 AND (r.user_id = $2 OR r.group_id IN (SELECT group_id FROM app.app_group_member WHERE tenant_id = $1 AND user_id = $2))
        ORDER BY r.role`,
      [tenantId, id],
    );
    const groupIds = new Set(groups.rows.map((g) => g.id));
    const studio = ((await this.studio.assignments()) as StudioAssignment[]).filter(
      (a) => a.active && (a.userId === id || (a.groupId !== null && groupIds.has(a.groupId))),
    );
    return {
      groups: groups.rows.map((g) => ({ id: g.id, name: g.name, fromDirectory: g.external_id !== null })),
      roles: roles.rows.map((r) => ({ grantId: r.id, role: r.role, viaGroup: r.group_id ? { id: r.group_id, name: r.group_name } : null })),
      studioRoles: studio.map((s) => ({ role: s.role, appCode: s.appCode, serviceCode: s.serviceCode, validUntil: s.validUntil })),
    };
  }

  async setPlacement(id: string, input: unknown) {
    const p = parse(placementInput, input);
    await this.requireAdmin();
    const { tenantId } = ctx();
    const tx = currentTx();
    const person = await tx.query<{ external_id: string }>(`SELECT external_id FROM app.app_user WHERE tenant_id = $1 AND id = $2 AND NOT is_system`, [tenantId, id]);
    if (!person.rows[0]) throw notFound('Person');
    // Back to the directory: take its current values now (the next sync would do the same).
    const fromDir = p.useDirectory.length ? await this.directory.valuesFor(tenantId, person.rows[0].external_id) : null;
    let unitId: string | null | undefined = p.orgUnitId;
    let unitSource: 'manual' | 'directory' | undefined = p.orgUnitId !== undefined ? 'manual' : undefined;
    if (p.useDirectory.includes('department')) {
      unitSource = 'directory';
      unitId = fromDir?.department
        ? ((await tx.query<{ id: string }>(`SELECT id FROM app.org_unit WHERE tenant_id = $1 AND directory_name = $2`, [tenantId, fromDir.department])).rows[0]?.id ?? null)
        : null;
    }
    let managerId: string | null | undefined = p.managerId;
    let managerSource: 'manual' | 'directory' | undefined = p.managerId !== undefined ? 'manual' : undefined;
    if (p.useDirectory.includes('manager')) {
      managerSource = 'directory';
      managerId = fromDir?.managerExternalId
        ? ((await tx.query<{ id: string }>(`SELECT id FROM app.app_user WHERE tenant_id = $1 AND external_id = $2`, [tenantId, fromDir.managerExternalId])).rows[0]?.id ?? null)
        : null;
    }
    if (managerId === id) throw invalid('manager_self', 'A person cannot be their own manager');
    let unitName: string | null = null;
    if (unitId) {
      unitName = (await tx.query<{ name: string }>(`SELECT name FROM app.org_unit WHERE tenant_id = $1 AND id = $2`, [tenantId, unitId])).rows[0]?.name ?? null;
      if (!unitName) throw invalid('unit_not_found', 'That department does not exist');
    }
    try {
      await tx.query(
        `UPDATE app.app_user SET
            org_unit_id = CASE WHEN $3 THEN $4::uuid ELSE org_unit_id END,
            org_unit_source = coalesce($5, org_unit_source),
            -- The profile's department follows the unit, so forms prefill what the admin chose.
            profile = CASE WHEN NOT $3 THEN profile WHEN $6::text IS NULL THEN profile - 'department' ELSE jsonb_set(profile, '{department}', to_jsonb($6::text)) END,
            manager_id = CASE WHEN $7 THEN $8::uuid ELSE manager_id END,
            manager_source = coalesce($9, manager_source)
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, id, unitSource !== undefined, unitId ?? null, unitSource ?? null, unitName, managerSource !== undefined, managerId ?? null, managerSource ?? null],
      );
    } catch (e) {
      if (isPgError(e, '23503')) throw invalid('reference_invalid', 'The department or manager does not exist');
      throw e;
    }
    return this.get(id);
  }

  async disable(id: string, input: unknown) {
    const p = parse(disableInput, input);
    await this.requireAdmin();
    const { tenantId, userId } = ctx();
    if (id === userId) throw forbidden('self_disable', 'You cannot disable yourself');
    const r = await currentTx().query(
      `UPDATE app.app_user SET active = false, disabled_at = now(), disabled_by = $3, disabled_reason = $4
        WHERE tenant_id = $1 AND id = $2 AND NOT is_system AND active`,
      [tenantId, id, userId, p.reason],
    );
    if (!r.rowCount) throw conflict('already_disabled', 'This person is already disabled');
    return this.get(id);
  }

  async enable(id: string) {
    await this.requireAdmin();
    const { tenantId } = ctx();
    const r = await currentTx().query(
      `UPDATE app.app_user SET active = true, disabled_at = NULL, disabled_by = NULL, disabled_reason = ''
        WHERE tenant_id = $1 AND id = $2 AND NOT is_system AND NOT active`,
      [tenantId, id],
    );
    if (!r.rowCount) throw conflict('already_active', 'This person is already active');
    return this.get(id);
  }

  async review(id: string, input: unknown) {
    const p = parse(reviewInput, input);
    await this.requireAdmin();
    const { tenantId, userId } = ctx();
    if (id === userId) throw forbidden('self_review', 'Someone else must review your access');
    const snapshot = await this.accessOf(tenantId, id);
    await currentTx().query(
      `INSERT INTO app.access_review (tenant_id, user_id, reviewer_id, decision, note, snapshot) VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, id, userId, p.decision, p.note, JSON.stringify(snapshot)],
    );
    return this.get(id);
  }

  /** Who is due a review: active people never reviewed, or not in the last `days` days. */
  async reviewQueue(days = 90) {
    await this.requireReader();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{ id: string; display_name: string; unit_name: string | null; last: Date | null; roles: number; groups: number }>(
      `SELECT u.id, u.display_name, o.name AS unit_name,
              (SELECT max(r.reviewed_at) FROM app.access_review r WHERE r.tenant_id = u.tenant_id AND r.user_id = u.id) AS last,
              (SELECT count(*)::int FROM app.app_role_grant g WHERE g.tenant_id = u.tenant_id AND g.user_id = u.id) AS roles,
              (SELECT count(*)::int FROM app.app_group_member m WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id) AS groups
         FROM app.app_user u LEFT JOIN app.org_unit o ON o.tenant_id = u.tenant_id AND o.id = u.org_unit_id
        WHERE u.tenant_id = $1 AND u.active AND NOT u.is_system
        ORDER BY last NULLS FIRST, u.display_name LIMIT 500`,
      [tenantId],
    );
    const due = Date.now() - Math.min(Math.max(days, 1), 730) * 86_400_000;
    return rows
      .filter((r) => !r.last || r.last.getTime() < due)
      .map((r) => ({ id: r.id, displayName: r.display_name, orgUnitName: r.unit_name, lastReviewedAt: r.last?.toISOString() ?? null, roles: r.roles, groups: r.groups }));
  }

  // ---------------------------------------------------------------- directory

  async directoryStatus() {
    await this.requireReader();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{
      id: string;
      trigger: string;
      started_at: Date;
      finished_at: Date | null;
      status: string;
      counts: Record<string, number>;
      error: string | null;
      started_by_name: string | null;
    }>(
      `SELECT r.id, r.trigger, r.started_at, r.finished_at, r.status, r.counts, r.error, u.display_name AS started_by_name
         FROM app.directory_sync_run r LEFT JOIN app.app_user u ON u.tenant_id = r.tenant_id AND u.id = r.started_by
        WHERE r.tenant_id = $1 ORDER BY r.started_at DESC LIMIT 20`,
      [tenantId],
    );
    const src = await currentTx().query<{ directory_url: string }>(`SELECT directory_url FROM app.directory_sources($1)`, [tenantId]);
    return {
      connected: this.directory.configured() && !!src.rows[0],
      directoryUrl: src.rows[0]?.directory_url ?? null,
      runs: rows.map((r) => ({
        id: r.id,
        trigger: r.trigger,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at?.toISOString() ?? null,
        status: r.status,
        counts: r.counts,
        error: r.error,
        startedByName: r.started_by_name,
      })),
    };
  }

  async syncNow() {
    await this.requireAdmin();
    const { tenantId, userId } = ctx();
    try {
      const r = await this.directory.sync(tenantId, 'manual', userId);
      return { runId: r.runId, counts: r.counts };
    } catch (e) {
      if ((e as { status?: number }).status) throw e;
      throw invalid('directory_sync_failed', `The directory could not be read: ${(e as Error).message}`);
    }
  }

  async candidates(q: string) {
    await this.requireAdmin();
    const { tenantId } = ctx();
    try {
      return await this.directory.candidates(tenantId, q ?? '');
    } catch (e) {
      if ((e as { status?: number }).status) throw e;
      throw invalid('directory_unavailable', `The directory could not be read: ${(e as Error).message}`);
    }
  }

  async addFromDirectory(input: unknown) {
    const p = parse(addPersonInput, input);
    await this.requireAdmin();
    const { tenantId, userId } = ctx();
    const r = await this.directory.sync(tenantId, 'person_added', userId, p.externalId);
    return { id: r.userId! };
  }

  // ---------------------------------------------------------------- departments

  async units() {
    await this.requireReader();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{
      id: string;
      name: string;
      name_ar: string | null;
      directory_name: string | null;
      parent_id: string | null;
      parent_source: string;
      head_user_id: string | null;
      head_name: string | null;
      head_source: string;
      code: string | null;
      short_code: string | null;
      members: number;
    }>(
      `SELECT o.id, o.name, o.name_ar, o.code, o.short_code, o.directory_name, o.parent_id, o.parent_source, o.head_user_id, h.display_name AS head_name, o.head_source,
              (SELECT count(*)::int FROM app.app_user u WHERE u.tenant_id = o.tenant_id AND u.org_unit_id = o.id AND u.active) AS members
         FROM app.org_unit o LEFT JOIN app.app_user h ON h.tenant_id = o.tenant_id AND h.id = o.head_user_id
        WHERE o.tenant_id = $1 AND o.active ORDER BY o.name`,
      [tenantId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      nameAr: r.name_ar,
      fromDirectory: r.directory_name !== null,
      parentId: r.parent_id,
      parentSource: r.parent_source,
      headUserId: r.head_user_id,
      headName: r.head_name,
      headSource: r.head_source,
      code: r.code,
      shortCode: r.short_code,
      members: r.members,
    }));
  }

  async createUnit(input: unknown) {
    const p = parse(unitInput, input);
    await this.requireAdmin();
    const { tenantId } = ctx();
    try {
      const { rows } = await currentTx().query<{ id: string }>(
        `INSERT INTO app.org_unit (tenant_id, name, name_ar, parent_id, parent_source, head_user_id, head_source, code, short_code)
         VALUES ($1, $2, $3, $4, 'manual', $5, 'manual', $6, $7) RETURNING id`,
        [tenantId, p.name, p.nameAr || null, p.parentId ?? null, p.headUserId ?? null, p.code || null, p.shortCode || null],
      );
      return { id: rows[0]!.id };
    } catch (e) {
      throw unitError(e);
    }
  }

  async updateUnit(id: string, input: unknown) {
    const p = parse(unitUpdate, input);
    await this.requireAdmin();
    const { tenantId } = ctx();
    const sets: string[] = [];
    const params: unknown[] = [tenantId, id];
    const set = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    if (p.name !== undefined) set('name', p.name);
    if (p.nameAr !== undefined) set('name_ar', p.nameAr || null);
    if (p.code !== undefined) set('code', p.code || null);
    if (p.shortCode !== undefined) set('short_code', p.shortCode || null);
    if (p.useDirectory.includes('parent')) sets.push(`parent_source = 'directory'`);
    else if (p.parentId !== undefined) {
      set('parent_id', p.parentId);
      sets.push(`parent_source = 'manual'`);
    }
    if (p.useDirectory.includes('head')) sets.push(`head_source = 'directory'`);
    else if (p.headUserId !== undefined) {
      set('head_user_id', p.headUserId);
      sets.push(`head_source = 'manual'`);
    }
    if (!sets.length) return { id };
    try {
      const r = await currentTx().query(`UPDATE app.org_unit SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2`, params);
      if (!r.rowCount) throw notFound('Department');
    } catch (e) {
      throw unitError(e);
    }
    return { id };
  }

  // ---------------------------------------------------------------- groups and roles

  async groups() {
    await this.requireReader();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{ id: string; name: string; external_id: string | null; active: boolean; members: number; roles: string[] }>(
      `SELECT g.id, g.name, g.external_id, g.active,
              (SELECT count(*)::int FROM app.app_group_member m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id) AS members,
              coalesce((SELECT array_agg(r.role ORDER BY r.role) FROM app.app_role_grant r WHERE r.tenant_id = g.tenant_id AND r.group_id = g.id), '{}') AS roles
         FROM app.app_group g WHERE g.tenant_id = $1 ORDER BY g.active DESC, g.name LIMIT 1000`,
      [tenantId],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, fromDirectory: r.external_id !== null, active: r.active, members: r.members, roles: r.roles }));
  }

  async createGroup(input: unknown) {
    const p = parse(groupInput, input);
    await this.requireAdmin();
    try {
      const { rows } = await currentTx().query<{ id: string }>(`INSERT INTO app.app_group (tenant_id, name) VALUES ($1, $2) RETURNING id`, [ctx().tenantId, p.name]);
      return { id: rows[0]!.id };
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('group_name_taken', 'A group with this name already exists');
      throw e;
    }
  }

  async updateGroup(id: string, input: unknown) {
    const p = parse(groupUpdate, input);
    await this.requireAdmin();
    await this.portalGroup(id);
    try {
      await currentTx().query(
        `UPDATE app.app_group SET name = coalesce($3, name), active = coalesce($4, active) WHERE tenant_id = $1 AND id = $2`,
        [ctx().tenantId, id, p.name ?? null, p.active ?? null],
      );
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('group_name_taken', 'A group with this name already exists');
      throw e;
    }
    return { id };
  }

  async members(groupId: string) {
    await this.requireReader();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{ id: string; display_name: string; email: string; active: boolean }>(
      `SELECT u.id, u.display_name, u.email, u.active FROM app.app_group_member m JOIN app.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
        WHERE m.tenant_id = $1 AND m.group_id = $2 ORDER BY u.display_name LIMIT 2000`,
      [tenantId, groupId],
    );
    return rows.map((r) => ({ id: r.id, displayName: r.display_name, email: r.email, active: r.active }));
  }

  async addMember(groupId: string, input: unknown) {
    const p = parse(memberInput, input);
    await this.requireAdmin();
    await this.portalGroup(groupId);
    try {
      await currentTx().query(`INSERT INTO app.app_group_member (tenant_id, group_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
        ctx().tenantId,
        groupId,
        p.userId,
      ]);
    } catch (e) {
      if (isPgError(e, '23503')) throw invalid('person_not_found', 'That person does not exist');
      throw e;
    }
    return this.members(groupId);
  }

  async removeMember(groupId: string, userId: string) {
    await this.requireAdmin();
    await this.portalGroup(groupId);
    await currentTx().query(`DELETE FROM app.app_group_member WHERE tenant_id = $1 AND group_id = $2 AND user_id = $3`, [ctx().tenantId, groupId, userId]);
    return this.members(groupId);
  }

  // ---------------------------------------------------------------- profile fields (P8)

  async profileFields(): Promise<ProfileFieldView[]> {
    await this.requireReader();
    const { rows } = await currentTx().query<{
      id: string;
      key: string;
      label: string;
      label_ar: string | null;
      source: string | null;
      edit: 'directory' | 'admin';
      active: boolean;
      position: number;
      filled: number;
    }>(
      `SELECT f.id, f.key, f.label, f.label_ar, f.source, f.edit, f.active, f.position,
              (SELECT count(*)::int FROM app.app_user u WHERE u.tenant_id = f.tenant_id AND NOT u.is_system AND u.profile_extra ? f.key) AS filled
         FROM app.profile_field f WHERE f.tenant_id = $1 ORDER BY f.active DESC, f.position, f.label`,
      [ctx().tenantId],
    );
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      label: r.label,
      labelAr: r.label_ar,
      source: r.source,
      edit: r.edit,
      active: r.active,
      position: r.position,
      filled: r.filled,
    }));
  }

  /** Adds a field (id null) or changes one; the key never changes once made (forms point to it). */
  async saveProfileField(id: string | null, input: unknown): Promise<ProfileFieldView[]> {
    const p = parse(profileFieldInput, input);
    await this.requireAdmin();
    const { tenantId } = ctx();
    const tx = currentTx();
    try {
      if (id) {
        const r = await tx.query(
          `UPDATE app.profile_field SET label = $4, label_ar = $5, source = $6, edit = $7, active = coalesce($8, active),
                  position = coalesce($9, position), version = version + 1, updated_at = now()
            WHERE tenant_id = $1 AND id = $2 AND key = $3`,
          [tenantId, id, p.key, p.label, p.labelAr || null, p.source || null, p.edit, p.active ?? null, p.position ?? null],
        );
        if (!r.rowCount) throw notFound('Profile field');
      } else {
        await tx.query(
          `INSERT INTO app.profile_field (tenant_id, key, label, label_ar, source, edit, position)
           VALUES ($1, $2, $3, $4, $5, $6, coalesce($7, (SELECT coalesce(max(position), 0) + 1 FROM app.profile_field WHERE tenant_id = $1)))`,
          [tenantId, p.key, p.label, p.labelAr || null, p.source || null, p.edit, p.position ?? null],
        );
      }
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('profile_field_taken', 'Another field already uses this name');
      throw e;
    }
    return this.profileFields();
  }

  /** What the directory holds for one person under the given attributes, read now. */
  async tryProfileField(input: unknown): Promise<{ person: string; values: Record<string, string | null> }> {
    const p = parse(tryInput, input);
    await this.requireAdmin();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{ external_id: string; display_name: string }>(
      `SELECT external_id, display_name FROM app.app_user WHERE tenant_id = $1 AND id = $2 AND NOT is_system`,
      [tenantId, p.userId],
    );
    if (!rows[0]) throw notFound('Person');
    return { person: rows[0].display_name, values: await this.directory.tryAttributes(tenantId, rows[0].external_id, p.sources) };
  }

  /** A people admin sets the fields kept by hand (directory-kept ones come from the directory only). */
  async setProfileExtra(id: string, input: unknown) {
    const p = parse(extraInput, input);
    await this.requireAdmin();
    const { tenantId } = ctx();
    const tx = currentTx();
    const fields = await tx.query<{ key: string; edit: string }>(`SELECT key, edit FROM app.profile_field WHERE tenant_id = $1 AND active`, [tenantId]);
    const byKey = new Map(fields.rows.map((f) => [f.key, f.edit]));
    for (const k of Object.keys(p.values)) {
      if (!byKey.has(k)) throw invalid('profile_field_unknown', `There is no profile field ${k}`);
      if (byKey.get(k) !== 'admin') throw forbidden('profile_field_directory', 'This field comes from the directory and is changed there');
    }
    const set = Object.fromEntries(Object.entries(p.values).filter(([, v]) => v));
    const cleared = Object.entries(p.values).filter(([, v]) => !v).map(([k]) => k);
    const r = await tx.query(
      `UPDATE app.app_user SET profile_extra = (profile_extra - $3::text[]) || $4::jsonb WHERE tenant_id = $1 AND id = $2 AND NOT is_system`,
      [tenantId, id, cleared, JSON.stringify(set)],
    );
    if (!r.rowCount) throw notFound('Person');
    return this.get(id);
  }

  async roleGrants() {
    await this.requireReader();
    const { tenantId } = ctx();
    const { rows } = await currentTx().query<{ id: string; role: string; user_id: string | null; group_id: string | null; user_name: string | null; group_name: string | null; created_at: Date }>(
      `SELECT r.id, r.role, r.user_id, r.group_id, u.display_name AS user_name, g.name AS group_name, r.created_at
         FROM app.app_role_grant r
         LEFT JOIN app.app_user u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
         LEFT JOIN app.app_group g ON g.tenant_id = r.tenant_id AND g.id = r.group_id
        WHERE r.tenant_id = $1 AND (u.id IS NULL OR NOT u.is_system) ORDER BY r.role, coalesce(g.name, u.display_name) LIMIT 2000`,
      [tenantId],
    );
    return rows.map((r) => ({ id: r.id, role: r.role, userId: r.user_id, groupId: r.group_id, userName: r.user_name, groupName: r.group_name, createdAt: r.created_at.toISOString() }));
  }

  /** The roles by module, with how many people and groups hold each; roles in use outside the catalog come last. */
  async roleCatalog() {
    await this.requireReader();
    const { rows } = await currentTx().query<{ role: string; people: number; groups: number }>(
      `SELECT r.role, count(*) FILTER (WHERE r.user_id IS NOT NULL)::int AS people, count(*) FILTER (WHERE r.group_id IS NOT NULL)::int AS groups
         FROM app.app_role_grant r LEFT JOIN app.app_user u ON u.tenant_id = r.tenant_id AND u.id = r.user_id
        WHERE r.tenant_id = $1 AND (u.id IS NULL OR NOT u.is_system) GROUP BY r.role ORDER BY r.role`,
      [ctx().tenantId],
    );
    const held = new Map(rows.map((r) => [r.role, { people: r.people, groups: r.groups }]));
    const none = { people: 0, groups: 0 };
    return {
      modules: ROLE_CATALOG.map((m) => ({ code: m.code, roles: m.roles.map((role) => ({ role, ...(held.get(role) ?? none) })) })),
      other: rows.filter((r) => !isCatalogRole(r.role) && !r.role.startsWith('platform.')).map((r) => ({ role: r.role, people: r.people, groups: r.groups })),
    };
  }

  async grantRole(input: unknown) {
    const p = parse(roleGrantInput, input);
    await this.requireAdmin();
    const { tenantId, userId } = ctx();
    if (p.userId === userId) throw forbidden('self_grant', 'You cannot grant roles to yourself');
    if (p.role.startsWith('studio.') || (p.role.startsWith('platform.') && !isCatalogRole(p.role))) {
      throw invalid('role_reserved', 'Studio roles are granted on the Studio roles page');
    }
    try {
      const { rows } = await currentTx().query<{ id: string }>(
        `INSERT INTO app.app_role_grant (tenant_id, role, user_id, group_id) VALUES ($1, $2, $3, $4) RETURNING id`,
        [tenantId, p.role, p.userId ?? null, p.groupId ?? null],
      );
      return { id: rows[0]!.id };
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('role_already_granted', 'This role is already granted there');
      if (isPgError(e, '23503')) throw invalid('grant_reference_invalid', 'The person or group does not exist');
      throw e;
    }
  }

  async revokeRole(id: string) {
    await this.requireAdmin();
    const r = await currentTx().query(
      `DELETE FROM app.app_role_grant WHERE tenant_id = $1 AND id = $2 AND (role NOT LIKE 'platform.%' OR role = ANY ($3::text[]))`,
      [ctx().tenantId, id, GRANTABLE_PLATFORM_ROLES],
    );
    if (!r.rowCount) throw notFound('Role grant');
  }

  // ---------------------------------------------------------------- internals

  private async portalGroup(id: string): Promise<void> {
    const { rows } = await currentTx().query<{ external_id: string | null }>(`SELECT external_id FROM app.app_group WHERE tenant_id = $1 AND id = $2`, [
      ctx().tenantId,
      id,
    ]);
    if (!rows[0]) throw notFound('Group');
    if (rows[0].external_id) throw forbidden('directory_group', 'Groups from the directory are changed in the directory');
  }

  private async requireAdmin(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>('SELECT app.ctx_is_people_admin() AS ok');
    if (!rows[0]?.ok) throw forbidden('people_admin_required', 'Only tenant-wide Studio admins manage people');
  }

  private async requireReader(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>(
      `SELECT app.ctx_is_people_admin() OR (app.ctx_has_role('studio.auditor') AND app.studio_has_role('auditor', NULL, NULL)) AS ok`,
    );
    if (!rows[0]?.ok) throw forbidden('people_reader_required', 'Only Studio admins and auditors see people administration');
  }
}

function unitError(e: unknown): unknown {
  if (isPgError(e, '23505', 'org_unit_code_uk')) return conflict('unit_code_taken', 'Another department already uses this code');
  if (isPgError(e, '23505', 'org_unit_short_code_uk')) return conflict('unit_short_code_taken', 'Another department already uses this short code');
  if (isPgError(e, '23505')) return conflict('unit_name_taken', 'A department with this name already exists');
  if (isPgError(e, '23514', 'org_unit_cycle_ck') || isPgError(e, '23514', 'org_unit_parent_self_ck')) {
    return invalid('unit_cycle', 'A department cannot sit under itself or one of its own sub-departments');
  }
  if (isPgError(e, '23503')) return invalid('reference_invalid', 'The parent department or head does not exist');
  return e;
}
