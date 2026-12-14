import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SlaService } from '../../src/platform/sla/sla.service';
import { TenantSettingsService } from '../../src/platform/tenant-settings/tenant-settings.service';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { addUsers, asUser, closeDatabase, database } from '../support/engine';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

describe('tenant settings', () => {
  let t: TenantFixture;
  let other: TenantFixture;
  let u: Record<string, string>;
  let o: Record<string, string>;
  let settings: TenantSettingsService;
  const m = () => pool('app_migrator');
  const grantAdmin = (tenantId: string, userId: string) =>
    m().query(
      `INSERT INTO app.studio_role_assignment (tenant_id, role, user_id, valid, reason) VALUES ($1, 'admin', $2, tstzrange(now(), now() + interval '30 days'), 'test')`,
      [tenantId, userId],
    );
  const asAdmin = <T>(fn: () => Promise<T>) => asUser(t, u.admin!, fn, { roles: ['studio.admin'] });

  beforeAll(async () => {
    t = await createTenant('settings');
    other = await createTenant('settings2');
    u = await addUsers(t, ['admin']);
    o = await addUsers(other, ['admin']);
    await grantAdmin(t.tenantId, u.admin!);
    await grantAdmin(other.tenantId, o.admin!);
    settings = new TenantSettingsService(database(), new SlaService());
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('is for tenant-wide Studio admins only', async () => {
    await expect(asUser(t, t.alice, () => settings.get())).rejects.toMatchObject({ response: { code: 'settings_admin_required' } });
    await expect(asUser(t, t.alice, () => settings.setBranding({ accent: 'blue' }), { roles: ['studio.admin'] })).rejects.toMatchObject({
      response: { code: 'settings_admin_required' },
    });
  });

  it('sets the name and a design-system colour, and publishes them before sign-in', async () => {
    const s = await asAdmin(() => settings.setBranding({ portalName: 'Acme Services', portalNameAr: 'خدمات أكمي', accent: 'plum' }));
    expect(s).toMatchObject({ portalName: 'Acme Services', portalNameAr: 'خدمات أكمي', accent: 'plum', logoVersion: null });
    for (const bad of ['magenta-ish', '#fff', 'ff00ff', '#ff00ffaa', 'red'])
      await expect(asAdmin(() => settings.setBranding({ accent: bad }))).rejects.toMatchObject({ status: 400 });
    const slug = (await m().query(`SELECT slug FROM app.tenant WHERE id = $1`, [t.tenantId])).rows[0].slug;
    expect(await settings.publicBranding(slug)).toMatchObject({ portalName: 'Acme Services', accent: 'plum' });
    expect(await settings.publicBranding('no-such-tenant')).toBeNull();
    // A named colour added later, and the organisation's own colour (stored lower case).
    expect((await asAdmin(() => settings.setBranding({ accent: 'forest' }))).accent).toBe('forest');
    expect((await asAdmin(() => settings.setBranding({ accent: '#FF00FF' }))).accent).toBe('#ff00ff');
    expect(await settings.publicBranding(slug)).toMatchObject({ accent: '#ff00ff' });
    const cleared = await asAdmin(() => settings.setBranding({ portalName: '' }));
    expect(cleared.portalName).toBeNull();
  });

  it('accepts a real PNG logo, refuses other files, and serves it by slug', async () => {
    await expect(asAdmin(() => settings.setLogo('image/png', Buffer.from('<svg/>')))).rejects.toMatchObject({ response: { code: 'logo_type' } });
    await expect(asAdmin(() => settings.setLogo('image/jpeg', PNG))).rejects.toMatchObject({ response: { code: 'logo_type' } });
    await expect(asAdmin(() => settings.setLogo('image/png', Buffer.alloc(300_000)))).rejects.toMatchObject({ response: { code: 'logo_too_large' } });
    const s = await asAdmin(() => settings.setLogo('image/png', PNG));
    expect(s.logoVersion).toMatch(/^\d+$/);
    const slug = (await m().query(`SELECT slug FROM app.tenant WHERE id = $1`, [t.tenantId])).rows[0].slug;
    expect((await settings.publicLogo(slug))?.data.equals(PNG)).toBe(true);
    await asAdmin(() => settings.removeLogo());
    expect(await settings.publicLogo(slug)).toBeNull();
  });

  it('verifies a custom domain by DNS before it maps to the tenant, one tenant per domain', async () => {
    const s = await asAdmin(() => settings.setDomain({ domain: 'Portal.Acme.example' }));
    expect(s).toMatchObject({ customDomain: 'portal.acme.example', domainVerifiedAt: null });
    expect(s.domainToken).toMatch(/^portal-verify=[0-9a-f]{32}$/);
    expect(await settings.slugForHost('portal.acme.example')).toBeNull();
    settings.lookupTxt = async () => [['something-else']];
    expect((await asAdmin(() => settings.verifyDomain())).found).toBe(false);
    settings.lookupTxt = async (name) => (name === '_portal-verify.portal.acme.example' ? [[s.domainToken!.slice(0, 10), s.domainToken!.slice(10)]] : []);
    const v = await asAdmin(() => settings.verifyDomain());
    expect(v.found).toBe(true);
    expect(v.domainVerifiedAt).not.toBeNull();
    const slug = (await m().query(`SELECT slug FROM app.tenant WHERE id = $1`, [t.tenantId])).rows[0].slug;
    expect(await settings.slugForHost('PORTAL.acme.example')).toBe(slug);
    await expect(asUser(other, o.admin!, () => settings.setDomain({ domain: 'portal.acme.example' }), { roles: ['studio.admin'] })).rejects.toMatchObject({
      response: { code: 'domain_taken' },
    });
    await expect(asAdmin(() => settings.setDomain({ domain: 'not a host' }))).rejects.toMatchObject({ response: { code: 'domain_invalid' } });
    const changed = await asAdmin(() => settings.setDomain({ domain: 'services.acme.example' }));
    expect(changed.domainVerifiedAt).toBeNull();
    expect(changed.domainToken).not.toBe(s.domainToken);
  });

  it('keeps the working week, time zone and holidays on the default calendar', async () => {
    const day = [['08:00', '15:00']];
    let s = await asAdmin(() => settings.setCalendar({ timezone: 'Asia/Riyadh', workingHours: { sun: day, mon: day, tue: day, wed: day, thu: day } }));
    expect(s.calendar).toMatchObject({ timezone: 'Asia/Riyadh', holidays: [] });
    await expect(asAdmin(() => settings.setCalendar({ timezone: 'Mars/Olympus', workingHours: { mon: day } }))).rejects.toMatchObject({
      response: { code: 'calendar_timezone' },
    });
    await expect(asAdmin(() => settings.setCalendar({ timezone: 'UTC', workingHours: {} }))).rejects.toMatchObject({ response: { code: 'calendar_invalid' } });
    await asAdmin(() => settings.setHoliday({ day: '2027-09-23', name: 'National Day' }));
    s = await asAdmin(() => settings.setHoliday({ day: '2027-09-23', name: 'Saudi National Day' }));
    expect(s.calendar!.holidays).toEqual([{ day: '2027-09-23', name: 'Saudi National Day' }]);
    s = await asAdmin(() => settings.removeHoliday('2027-09-23'));
    expect(s.calendar!.holidays).toEqual([]);
  });
  it('shows and changes the sign-in provider only after it answers with its keys', async () => {
    const m = pool('app_migrator');
    await m.query(`INSERT INTO app.tenant_idp (tenant_id, issuer, audience, jwks_uri, portal_client_id, portal_scope) VALUES ($1, $2, 'api://portal', $3, 'portal-web', 'api://portal/access_as_user')`, [
      t.tenantId,
      `https://login.example/${t.tenantId}/v2.0`,
      'https://login.example/keys',
    ]);
    expect(await asUser(t, t.alice, () => settings.signIn().catch((e: { response: { code: string } }) => e.response.code))).toBe('settings_admin_required');
    const now = (await asAdmin(() => settings.signIn()))!;
    expect(now).toMatchObject({ issuer: `https://login.example/${t.tenantId}/v2.0`, clientId: 'portal-web', subjectClaim: 'oid', version: 1 });

    // A fake provider: answers for one issuer only.
    const good = 'https://idp.new.example/tenant/v2.0';
    settings.fetchFn = async (url) => {
      const u = String(url);
      if (u === `${good}/.well-known/openid-configuration`)
        return Response.json({ issuer: good, jwks_uri: 'https://idp.new.example/keys', authorization_endpoint: 'https://idp.new.example/authorize' });
      if (u === 'https://idp.new.example/keys') return Response.json({ keys: [{ kid: 'a' }, { kid: 'b' }] });
      if (u === 'https://wrong.example/.well-known/openid-configuration') return Response.json({ issuer: 'https://other.example', jwks_uri: 'https://x' });
      return new Response('no', { status: 404 });
    };
    expect(await asAdmin(() => settings.testSignIn({ issuer: good }))).toEqual({
      ok: true,
      jwksUri: 'https://idp.new.example/keys',
      authorizationEndpoint: 'https://idp.new.example/authorize',
      keys: 2,
      error: null,
    });
    expect(await asAdmin(() => settings.testSignIn({ issuer: 'https://wrong.example' }))).toMatchObject({ ok: false, error: expect.stringMatching(/calls itself/) });
    expect(await asAdmin(() => settings.testSignIn({ issuer: 'https://down.example' }))).toMatchObject({ ok: false, error: expect.stringMatching(/did not answer/) });
    await expect(asAdmin(() => settings.testSignIn({ issuer: 'http://plain.example' }))).rejects.toMatchObject({ status: 400 });

    const body = { issuer: good, audience: 'api://portal-new', clientId: 'new-client', scope: 'api://portal-new/access_as_user', version: now.version };
    await expect(asAdmin(() => settings.saveSignIn({ ...body, issuer: 'https://down.example' }))).rejects.toMatchObject({ response: { code: 'signin_provider_unreachable' } });
    const saved = await asAdmin(() => settings.saveSignIn(body));
    expect(saved).toMatchObject({ issuer: good, jwksUri: 'https://idp.new.example/keys', clientId: 'new-client', audience: 'api://portal-new', version: 2 });
    // Saved with an old version: someone else changed it meanwhile.
    await expect(asAdmin(() => settings.saveSignIn(body))).rejects.toMatchObject({ response: { code: 'signin_changed' } });
    // The sign-in page now starts with the new provider.
    const slug = (await m.query(`SELECT slug FROM app.tenant WHERE id = $1`, [t.tenantId])).rows[0].slug;
    expect((await m.query(`SELECT * FROM app.public_login_config($1)`, [slug])).rows[0]).toMatchObject({ authority: good, client_id: 'new-client' });
  });
});
