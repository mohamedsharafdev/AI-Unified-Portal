import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProfileModule } from '../../src/platform/profile/public-api';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { createTestApp, TestIdp } from '../support/app';

/** Portal sign-in: public login configuration and user creation at first sign-in. */
describe('portal SSO', () => {
  let app: INestApplication;
  let idp: TestIdp;
  let t: TenantFixture;
  let slug: string;
  const m = () => pool('app_migrator');
  const http = () => request(app.getHttpServer());
  const me = (token: string) => http().get('/api/v1/me').set('Authorization', `Bearer ${token}`);
  const userByOid = async (oid: string) =>
    (await m().query(`SELECT id, email, display_name, active FROM app.app_user WHERE tenant_id = $1 AND external_id = $2`, [t.tenantId, oid])).rows[0];

  beforeAll(async () => {
    t = await createTenant('sso');
    slug = (await m().query(`SELECT slug FROM app.tenant WHERE id = $1`, [t.tenantId])).rows[0].slug;
    idp = await TestIdp.create();
    await idp.register(t.tenantId);
    await m().query(
      `UPDATE app.tenant_idp SET portal_client_id = 'portal-client', portal_scope = 'api://unified-portal/access_as_user', jit_company_id = $2
        WHERE tenant_id = $1`,
      [t.tenantId, t.companyA],
    );
    await m().query(`UPDATE app.app_group SET external_id = 'entra-ops' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.groupOps]);
    await m().query(`UPDATE app.app_group SET external_id = 'entra-fin' WHERE tenant_id = $1 AND id = $2`, [t.tenantId, t.groupFinance]);
    app = await createTestApp([idp], [ProfileModule]);
  });
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  describe('login configuration', () => {
    it('serves authority, client id and scope for a tenant slug without a token', async () => {
      const res = await http().get(`/api/v1/public/login-config?tenant=${slug}`).expect(200);
      expect(res.body).toEqual({ tenantName: expect.any(String), authority: idp.issuer, clientId: 'portal-client', scope: 'api://unified-portal/access_as_user' });
      expect(res.headers['cache-control']).toContain('max-age=300');
    });

    it('answers 404 alike for unknown, suspended and unconfigured tenants, and 400 for a malformed slug', async () => {
      await http().get('/api/v1/public/login-config?tenant=no-such-tenant').expect(404);
      await http().get('/api/v1/public/login-config?tenant=Bad_Slug!').expect(400);
      const other = await createTenant('sso-none');
      const otherSlug = (await m().query(`SELECT slug FROM app.tenant WHERE id = $1`, [other.tenantId])).rows[0].slug;
      await http().get(`/api/v1/public/login-config?tenant=${otherSlug}`).expect(404);
      await m().query(`UPDATE app.tenant SET status = 'suspended' WHERE id = $1`, [t.tenantId]);
      try {
        await http().get(`/api/v1/public/login-config?tenant=${slug}`).expect(404);
      } finally {
        await m().query(`UPDATE app.tenant SET status = 'active' WHERE id = $1`, [t.tenantId]);
      }
    });

    it('refuses a client id without a scope', async () => {
      await expect(m().query(`UPDATE app.tenant_idp SET portal_scope = NULL WHERE tenant_id = $1`, [t.tenantId])).rejects.toMatchObject({
        constraint: 'tenant_idp_portal_pair_ck',
      });
    });
  });

  describe('first sign-in', () => {
    it('creates the user from the token with the default company and IdP groups', async () => {
      const oid = randomUUID();
      const token = await idp.token(oid, { claims: { name: 'Layla Nasser', preferred_username: 'Layla.Nasser@Example.com', groups: ['entra-ops', 'unknown-group'] } });
      const res = await me(token).expect(200);
      expect(res.body).toMatchObject({ displayName: 'Layla Nasser', email: 'layla.nasser@example.com', locale: 'en' });
      expect(res.body.companies.map((c: { id: string }) => c.id)).toEqual([t.companyA]);
      expect(res.body.groups.map((g: { id: string }) => g.id)).toEqual([t.groupOps]);
      // Second request: same user, no duplicate.
      await me(token).expect(200);
      expect((await m().query(`SELECT count(*)::int AS n FROM app.app_user WHERE tenant_id = $1 AND external_id = $2`, [t.tenantId, oid])).rows[0].n).toBe(1);
    });

    it('syncs IdP groups on later sign-ins, leaves platform groups and keeps memberships when the claim is absent', async () => {
      const oid = randomUUID();
      const claims = { name: 'Omar', email: 'omar@example.com' };
      await me(await idp.token(oid, { claims: { ...claims, groups: ['entra-ops'] } })).expect(200);
      const u = await userByOid(oid);
      const local = (await m().query(`INSERT INTO app.app_group (tenant_id, name) VALUES ($1, $2) RETURNING id`, [t.tenantId, `local-${oid}`])).rows[0].id;
      await m().query(`INSERT INTO app.app_group_member (tenant_id, group_id, user_id) VALUES ($1, $2, $3)`, [t.tenantId, local, u.id]);

      let res = await me(await idp.token(oid, { claims: { ...claims, groups: ['entra-fin'] } })).expect(200);
      expect(res.body.groups.map((g: { id: string }) => g.id).sort()).toEqual([t.groupFinance, local].sort());

      res = await me(await idp.token(oid, { claims })).expect(200); // no groups claim (overage or not configured)
      expect(res.body.groups.map((g: { id: string }) => g.id).sort()).toEqual([t.groupFinance, local].sort());
    });

    it('refreshes name and email from the token', async () => {
      const oid = randomUUID();
      await me(await idp.token(oid, { claims: { name: 'Sara', email: 'sara@example.com' } })).expect(200);
      const res = await me(await idp.token(oid, { claims: { name: 'Sara Ali', email: 'sara.ali@example.com' } })).expect(200);
      expect(res.body).toMatchObject({ displayName: 'Sara Ali', email: 'sara.ali@example.com' });
    });

    it('does not create a user without an email, when JIT is off, or bring back a deactivated user', async () => {
      await me(await idp.token(randomUUID(), { claims: { name: 'No Mail' } })).expect(401);

      const gone = randomUUID();
      await me(await idp.token(gone, { claims: { email: 'gone@example.com' } })).expect(200);
      await m().query(`UPDATE app.app_user SET active = false WHERE tenant_id = $1 AND external_id = $2`, [t.tenantId, gone]);
      await me(await idp.token(gone, { claims: { email: 'gone@example.com' } })).expect(401);
      expect((await userByOid(gone)).active).toBe(false);

      await m().query(`UPDATE app.tenant_idp SET jit_provisioning = false WHERE tenant_id = $1`, [t.tenantId]);
      try {
        const oid = randomUUID();
        await me(await idp.token(oid, { claims: { email: 'late@example.com' } })).expect(401);
        expect(await userByOid(oid)).toBeUndefined();
      } finally {
        await m().query(`UPDATE app.tenant_idp SET jit_provisioning = true WHERE tenant_id = $1`, [t.tenantId]);
      }
    });

    it('creates one user when the first requests arrive together', async () => {
      const oid = randomUUID();
      const token = await idp.token(oid, { claims: { email: 'burst@example.com' } });
      const results = await Promise.all(Array.from({ length: 8 }, () => me(token)));
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    });

    it('never signs in as another tenant: the same oid at a second IdP is a different user', async () => {
      const t2 = await createTenant('sso2');
      const idp2 = await TestIdp.create();
      await idp2.register(t2.tenantId);
      const app2 = await createTestApp([idp, idp2], [ProfileModule]);
      try {
        const oid = randomUUID();
        const a = await request(app2.getHttpServer()).get('/api/v1/me').set('Authorization', `Bearer ${await idp.token(oid, { claims: { email: 'x@example.com' } })}`).expect(200);
        const b = await request(app2.getHttpServer()).get('/api/v1/me').set('Authorization', `Bearer ${await idp2.token(oid, { claims: { email: 'x@example.com' } })}`).expect(200);
        expect(a.body.id).not.toBe(b.body.id);
        expect(b.body.companies).toEqual([]); // idp2 has no default company
      } finally {
        await app2.close();
      }
    });
  });
});
