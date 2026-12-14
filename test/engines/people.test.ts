import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/platform/shared/config/config';
import type { DirectoryPerson, DirectorySnapshot } from '../../src/platform/people/directory-client';
import { DirectorySyncService } from '../../src/platform/people/directory-sync.service';
import { PeopleService } from '../../src/platform/people/people.service';
import type { StudioService } from '../../src/platform/studio/studio.service';
import { closePools, createTenant, inTx, pool, type TenantFixture } from '../support/db';
import { asUser, closeDatabase, database } from '../support/engine';

/** A directory of eight people in three departments; Faisal heads Sales, Omar reports to him. */
function directory(): DirectorySnapshot & { set: (ext: string, p: Partial<DirectoryPerson>) => void } {
  const person = (externalId: string, displayName: string, department: string | null, managerExternalId: string | null): DirectoryPerson => ({
    externalId,
    displayName,
    email: `${externalId}@dir.example`,
    department,
    jobTitle: `${displayName} title`,
    employeeId: `E-${externalId}`,
    officeLocation: 'Jeddah',
    enabled: true,
    managerExternalId,
  });
  const people = [
    person('sara', 'Sara', 'Executive', null),
    person('faisal', 'Faisal', 'Sales', 'sara'),
    person('omar', 'Omar', 'Sales', 'faisal'),
    person('layla', 'Layla', 'Sales', 'omar'),
    person('noura', 'Noura', 'Sales', 'omar'),
    person('mariam', 'Mariam', 'Human resources', 'sara'),
    person('huda', 'Huda', 'Human resources', 'mariam'),
    person('admin', 'Admin', 'IT', null),
  ];
  return {
    people,
    groups: [
      { externalId: 'g-staff', name: 'All staff', memberExternalIds: people.map((p) => p.externalId) },
      { externalId: 'g-sales', name: 'Sales team', memberExternalIds: ['faisal', 'omar', 'layla', 'noura'] },
    ],
    set(ext, p) {
      Object.assign(people.find((x) => x.externalId === ext)!, p);
    },
  };
}

describe('people and directory sync', () => {
  let t: TenantFixture;
  let dir: ReturnType<typeof directory>;
  let sync: DirectorySyncService;
  let people: PeopleService;
  const id: Record<string, string> = {};

  const asAdmin = <T>(fn: () => Promise<T>) => asUser(t, id.admin!, fn, { roles: ['studio.admin'] });
  const q = (sql: string, params: unknown[] = []) => pool('app_migrator').query(sql, params);
  const unitOf = async (name: string) => (await q(`SELECT * FROM app.org_unit WHERE tenant_id = $1 AND directory_name = $2`, [t.tenantId, name])).rows[0];
  const userRow = async (ext: string) => (await q(`SELECT * FROM app.app_user WHERE tenant_id = $1 AND external_id = $2`, [t.tenantId, ext])).rows[0];

  beforeAll(async () => {
    t = await createTenant('people');
    dir = directory();
    // Everyone but Noura is already in the portal (signed in before).
    for (const p of dir.people.filter((x) => x.externalId !== 'noura')) {
      const r = await q(`INSERT INTO app.app_user (tenant_id, external_id, email, display_name) VALUES ($1, $2, $3, $4) RETURNING id`, [
        t.tenantId,
        p.externalId,
        p.email,
        p.displayName,
      ]);
      id[p.externalId] = r.rows[0].id;
    }
    await q(
      `INSERT INTO app.tenant_idp (tenant_id, issuer, audience, jwks_uri, jit_company_id, directory_url) VALUES ($1, $2, 'api://x', $3, $4, 'https://graph.test/v1.0')`,
      [t.tenantId, `https://idp.test/${randomUUID()}`, 'https://idp.test/keys', t.companyA],
    );
    await q(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '30 days'), 'test')`,
      [t.tenantId, id.admin],
    );
    sync = new DirectorySyncService(database(), loadConfig());
    sync.useReader(async () => dir);
    people = new PeopleService(sync, { assignments: async () => [] } as unknown as StudioService);
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('builds departments, heads, the tree, managers and groups from the directory', async () => {
    const r = await asAdmin(() => people.syncNow());
    expect(r.counts).toMatchObject({ units: 4, groups: 2, usersCreated: 0 });
    const sales = await unitOf('Sales');
    const exec = await unitOf('Executive');
    expect(sales.head_user_id).toBe(id.faisal);
    expect(sales.parent_id).toBe(exec.id);
    expect((await unitOf('Human resources')).head_user_id).toBe(id.mariam);
    const omar = await userRow('omar');
    expect(omar).toMatchObject({ manager_id: id.faisal, org_unit_id: sales.id });
    expect(omar.profile).toMatchObject({ department: 'Sales', jobTitle: 'Omar title', branch: 'Jeddah', employeeId: 'E-omar' });
    const g = await q(`SELECT g.name, count(m.*)::int AS n FROM app.app_group g LEFT JOIN app.app_group_member m ON m.tenant_id = g.tenant_id AND m.group_id = g.id
                        WHERE g.tenant_id = $1 AND g.external_id IS NOT NULL GROUP BY g.name ORDER BY g.name`, [t.tenantId]);
    // Noura is not in the portal yet, so she is in no group.
    expect(g.rows).toEqual([{ name: 'All staff', n: 7 }, { name: 'Sales team', n: 3 }]);
    const runs = await asAdmin(() => people.directoryStatus());
    expect(runs.runs[0]).toMatchObject({ trigger: 'manual', status: 'succeeded' });
  });

  it('finds the department head for the "department head" approver rule, skipping the requester', async () => {
    const head = async (u: string) => (await q(`SELECT app.department_head_of($1, $2) AS h`, [t.tenantId, u])).rows[0].h;
    expect(await head(id.layla!)).toBe(id.faisal);
    expect(await head(id.huda!)).toBe(id.mariam);
    // Faisal heads Sales, so his own request goes to the head of the unit above (Executive: Sara).
    expect(await head(id.faisal!)).toBe(id.sara);
  });

  it('adds a person from the directory with their department, manager, company and groups', async () => {
    const candidates = await asAdmin(() => people.candidates('nou'));
    expect(candidates.map((c) => c.externalId)).toEqual(['noura']);
    const added = await asAdmin(() => people.addFromDirectory({ externalId: 'noura' }));
    const noura = await asAdmin(() => people.get(added.id));
    expect(noura).toMatchObject({ displayName: 'Noura', orgUnitName: 'Sales', managerId: id.omar, departmentHead: { id: id.faisal }, fromDirectory: true });
    expect(noura.groups.map((g) => g.name)).toEqual(['All staff', 'Sales team']);
    const company = await q(`SELECT company_id FROM app.app_user_company WHERE tenant_id = $1 AND user_id = $2`, [t.tenantId, added.id]);
    expect(company.rows).toEqual([{ company_id: t.companyA }]);
    id.noura = added.id;
    expect(await asAdmin(() => people.candidates(''))).toEqual([]);
  });

  it('keeps a department and manager corrected by hand through later syncs, until set back to the directory', async () => {
    const hr = await unitOf('Human resources');
    await asAdmin(() => people.setPlacement(id.layla!, { orgUnitId: hr.id, managerId: id.mariam }));
    await asAdmin(() => people.syncNow());
    let layla = await userRow('layla');
    expect(layla).toMatchObject({ org_unit_id: hr.id, org_unit_source: 'manual', manager_id: id.mariam, manager_source: 'manual' });
    expect(layla.profile.department).toBe('Human resources');
    // A sign-in carrying the directory's department does not undo the correction either.
    await q(`UPDATE app.app_user SET profile = profile || '{"department":"Sales"}' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, id.layla]);
    expect((await userRow('layla')).profile.department).toBe('Human resources');
    const back = await asAdmin(() => people.setPlacement(id.layla!, { useDirectory: ['department', 'manager'] }));
    expect(back).toMatchObject({ orgUnitName: 'Sales', orgUnitSource: 'directory', managerId: id.omar, managerSource: 'directory' });
    layla = await userRow('layla');
    expect(layla.profile.department).toBe('Sales');
  });

  it('keeps a head and parent set by hand, and refuses a cycle', async () => {
    const sales = await unitOf('Sales');
    const hr = await unitOf('Human resources');
    await asAdmin(() => people.updateUnit(sales.id, { headUserId: id.omar, nameAr: 'المبيعات' }));
    await asAdmin(() => people.updateUnit(hr.id, { parentId: sales.id }));
    await expect(asAdmin(() => people.updateUnit(sales.id, { parentId: hr.id }))).rejects.toMatchObject({ response: { code: 'unit_cycle' } });
    await asAdmin(() => people.syncNow());
    expect(await unitOf('Sales')).toMatchObject({ head_user_id: id.omar, head_source: 'manual', name_ar: 'المبيعات' });
    expect((await unitOf('Human resources')).parent_id).toBe(sales.id);
    // Omar heads Sales by hand now: Layla's department head is Omar.
    expect((await q(`SELECT app.department_head_of($1, $2) AS h`, [t.tenantId, id.layla])).rows[0].h).toBe(id.omar);
    await asAdmin(() => people.updateUnit(sales.id, { useDirectory: ['head'] }));
    await asAdmin(() => people.syncNow());
    expect((await unitOf('Sales')).head_user_id).toBe(id.faisal);
  });

  it('keeps a department code and a short code for reference numbers, unique, kept by the directory sync', async () => {
    const sales = await unitOf('Sales');
    const hr = await unitOf('Human resources');
    await asAdmin(() => people.updateUnit(sales.id, { code: '2040', shortCode: 'sl' }));
    await asAdmin(() => people.syncNow());
    expect(await unitOf('Sales')).toMatchObject({ code: '2040', short_code: 'SL' });
    await expect(asAdmin(() => people.updateUnit(hr.id, { shortCode: 'SL' }))).rejects.toMatchObject({ response: { code: 'unit_short_code_taken' } });
    await expect(asAdmin(() => people.updateUnit(hr.id, { code: '2040' }))).rejects.toMatchObject({ response: { code: 'unit_code_taken' } });
    await expect(asAdmin(() => people.updateUnit(hr.id, { shortCode: 'H R' }))).rejects.toThrow();
    expect((await asAdmin(() => people.units())).find((u) => u.id === sales.id)).toMatchObject({ code: '2040', shortCode: 'SL' });
    await asAdmin(() => people.updateUnit(sales.id, { code: null, shortCode: null }));
    expect(await unitOf('Sales')).toMatchObject({ code: null, short_code: null });
  });

  it('follows the directory when an account is switched off and on, but not an admin decision', async () => {
    dir.set('huda', { enabled: false });
    await asAdmin(() => people.syncNow());
    expect(await userRow('huda')).toMatchObject({ active: false, disabled_reason: 'Disabled in the directory' });
    dir.set('huda', { enabled: true });
    await asAdmin(() => people.syncNow());
    expect((await userRow('huda')).active).toBe(true);

    await asAdmin(() => people.disable(id.huda!, { reason: 'Left the company' }));
    await asAdmin(() => people.syncNow());
    expect(await userRow('huda')).toMatchObject({ active: false, disabled_reason: 'Left the company', disabled_by: id.admin });
    await asAdmin(() => people.enable(id.huda!));
    expect((await userRow('huda')).active).toBe(true);
    await expect(asAdmin(() => people.disable(id.admin!, { reason: 'x' }))).rejects.toMatchObject({ response: { code: 'self_disable' } });
  });

  it('lets only tenant-wide Studio admins change people (API check and row security)', async () => {
    await expect(asUser(t, id.omar!, () => people.disable(id.layla!, { reason: 'x' }))).rejects.toMatchObject({ response: { code: 'people_admin_required' } });
    await expect(asUser(t, id.omar!, () => people.list({}))).rejects.toMatchObject({ response: { code: 'people_reader_required' } });
    // Claiming the role without a Studio assignment changes nothing in the database either.
    const r = await inTx(pool('app_rw'), { tenantId: t.tenantId, userId: id.omar, roles: ['studio.admin'] }, (c) =>
      c.query(`UPDATE app.app_user SET active = false, disabled_at = now() WHERE tenant_id = $1 AND id = $2`, [t.tenantId, id.layla]),
    );
    expect(r.rowCount).toBe(0);
    // Directory groups are read-only in the portal; portal groups are managed here.
    const staff = (await q(`SELECT id FROM app.app_group WHERE tenant_id = $1 AND external_id = 'g-staff'`, [t.tenantId])).rows[0].id;
    await expect(asAdmin(() => people.addMember(staff, { userId: id.admin }))).rejects.toMatchObject({ response: { code: 'directory_group' } });
    const g = await asAdmin(() => people.createGroup({ name: 'Business card users' }));
    const members = await asAdmin(() => people.addMember(g.id, { userId: id.noura }));
    expect(members.map((m) => m.displayName)).toEqual(['Noura']);
    await asAdmin(() => people.grantRole({ role: 'sales.approver', groupId: g.id }));
    const noura = await asAdmin(() => people.get(id.noura!));
    expect(noura.roles).toEqual([expect.objectContaining({ role: 'sales.approver', viaGroup: { id: g.id, name: 'Business card users' } })]);
    await expect(asAdmin(() => people.grantRole({ role: 'platform.tenant_owner', userId: id.noura }))).rejects.toMatchObject({ response: { code: 'role_reserved' } });
    await expect(asAdmin(() => people.grantRole({ role: 'studio.admin', userId: id.noura }))).rejects.toMatchObject({ response: { code: 'role_reserved' } });
  });

  it('records access reviews with what the person could do, never by themselves', async () => {
    const before = await asAdmin(() => people.reviewQueue());
    expect(before.map((p) => p.id)).toContain(id.noura);
    const after = await asAdmin(() => people.review(id.noura!, { decision: 'keep', note: 'Checked with Omar' }));
    expect(after.reviews[0]).toMatchObject({ decision: 'keep', note: 'Checked with Omar', reviewerName: 'Admin' });
    const snap = await q(`SELECT snapshot FROM app.access_review WHERE tenant_id = $1 AND user_id = $2`, [t.tenantId, id.noura]);
    expect(snap.rows[0].snapshot.roles[0].role).toBe('sales.approver');
    expect((await asAdmin(() => people.reviewQueue())).map((p) => p.id)).not.toContain(id.noura);
    await expect(asAdmin(() => people.review(id.admin!, { decision: 'keep' }))).rejects.toMatchObject({ response: { code: 'self_review' } });
    await expect(q(`UPDATE app.access_review SET note = 'x' WHERE tenant_id = $1`, [t.tenantId])).rejects.toThrow();
  });

  it('grants the catalog roles of each module on the person, and counts who holds them', async () => {
    const before = await asAdmin(() => people.roleCatalog());
    expect(before.modules.map((m) => m.code)).toEqual(['correspondence', 'tasks', 'administration']);
    expect(before.other).toEqual([expect.objectContaining({ role: 'sales.approver', people: 0, groups: 1 })]);
    const g = await asAdmin(() => people.grantRole({ role: 'platform.sla_admin', userId: id.layla }));
    await asAdmin(() => people.grantRole({ role: 'cts.admin', userId: id.layla }));
    const layla = await asAdmin(() => people.get(id.layla!));
    expect(layla.roles.map((r) => r.role)).toEqual(['cts.admin', 'platform.sla_admin']);
    const after = await asAdmin(() => people.roleCatalog());
    const admin = after.modules.find((m) => m.code === 'administration')!;
    expect(admin.roles.find((r) => r.role === 'platform.sla_admin')).toMatchObject({ people: 1, groups: 0 });
    // Someone who is not a people admin cannot read or change it.
    await expect(asUser(t, id.omar!, () => people.roleCatalog())).rejects.toMatchObject({ response: { code: 'people_reader_required' } });
    await asAdmin(() => people.revokeRole(g.id));
    expect((await asAdmin(() => people.get(id.layla!))).roles.map((r) => r.role)).toEqual(['cts.admin']);
  });

  it('maps directory attributes to profile fields of the organisation, kept by the directory or by hand', async () => {
    // The reader answers with the attributes asked for, as Graph would.
    const attrs: Record<string, Record<string, string>> = { layla: { mobilePhone: '+971 50 1', employeeType: 'Permanent' }, omar: { mobilePhone: '+971 50 2' } };
    let asked: string[] = [];
    sync.useReader(async (s) => {
      asked = s.attributes ?? [];
      return { ...dir, people: dir.people.map((p) => ({ ...p, attributes: Object.fromEntries(Object.entries(attrs[p.externalId] ?? {}).filter(([k]) => asked.includes(k))) })) };
    });
    await expect(asAdmin(() => people.saveProfileField(null, { key: 'employeeId', label: 'Again' }))).rejects.toThrow(/built-in/);
    await expect(asAdmin(() => people.saveProfileField(null, { key: 'mobile', label: 'Mobile' }))).rejects.toThrow(/attribute/);
    await asAdmin(() => people.saveProfileField(null, { key: 'mobile', label: 'Mobile', labelAr: 'الجوال', source: 'mobilePhone' }));
    const list = await asAdmin(() => people.saveProfileField(null, { key: 'grade', label: 'Grade', source: 'employeeType', edit: 'admin' }));
    expect(list.map((f) => [f.key, f.edit])).toEqual([
      ['mobile', 'directory'],
      ['grade', 'admin'],
    ]);
    await expect(asUser(t, id.omar!, () => people.saveProfileField(null, { key: 'x1', label: 'X', edit: 'admin' }))).rejects.toMatchObject({
      response: { code: 'people_admin_required' },
    });
    // Try it on someone before saving: read live from the directory.
    expect(await asAdmin(() => people.tryProfileField({ userId: id.layla, sources: ['employeeType'] }))).toEqual({ person: 'Layla', values: { employeeType: 'Permanent' } });

    // An admin sets Omar's grade by hand first; the sync fills only what is empty and always sets directory fields.
    await expect(asAdmin(() => people.setProfileExtra(id.omar!, { values: { mobile: '1' } }))).rejects.toMatchObject({ response: { code: 'profile_field_directory' } });
    await asAdmin(() => people.setProfileExtra(id.omar!, { values: { grade: 'G7' } }));
    await asAdmin(() => people.syncNow());
    expect(asked).toEqual(['employeeType', 'mobilePhone']);
    expect((await userRow('layla')).profile_extra).toEqual({ mobile: '+971 50 1', grade: 'Permanent' });
    expect((await userRow('omar')).profile_extra).toEqual({ mobile: '+971 50 2', grade: 'G7' });
    const layla = await asAdmin(() => people.get(id.layla!));
    expect(layla.profileFields).toEqual([
      expect.objectContaining({ key: 'mobile', labelAr: 'الجوال', edit: 'directory', value: '+971 50 1' }),
      expect.objectContaining({ key: 'grade', edit: 'admin', value: 'Permanent' }),
    ]);
    // Gone from the directory: the directory field goes too; the hand-kept one stays.
    attrs.layla = {};
    sync.useReader(async () => ({ ...dir, people: dir.people.map((p) => ({ ...p, attributes: (p.externalId === 'omar' ? { mobilePhone: '+971 50 2' } : {}) as Record<string, string> })) }));
    await asAdmin(() => people.syncNow());
    expect((await userRow('layla')).profile_extra).toEqual({ grade: 'Permanent' });
    expect((await asAdmin(() => people.profileFields())).map((f) => f.filled)).toEqual([1, 2]);
    sync.useReader(async () => dir);
  });

  it('records a failed sync with its error', async () => {
    sync.useReader(async () => {
      throw new Error('Graph is down');
    });
    await expect(asAdmin(() => people.syncNow())).rejects.toMatchObject({ response: { code: 'directory_sync_failed' } });
    const s = await asAdmin(() => people.directoryStatus());
    expect(s.runs[0]).toMatchObject({ status: 'failed', error: 'Graph is down' });
    sync.useReader(async () => dir);
  });
});
