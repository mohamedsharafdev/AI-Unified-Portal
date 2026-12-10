import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/platform/shared/config/config';
import type { DirectoryPhoto, DirectorySnapshot } from '../../src/platform/people/directory-client';
import { DirectorySyncService } from '../../src/platform/people/directory-sync.service';
import { PhotoController } from '../../src/platform/people/photo.controller';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { asUser, closeDatabase, database } from '../support/engine';

describe('employee photos from the directory', () => {
  let t: TenantFixture;
  let other: TenantFixture;
  let sync: DirectorySyncService;
  const id: Record<string, string> = {};
  const asked: string[][] = [];
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const q = (sql: string, params: unknown[] = []) => pool('app_migrator').query(sql, params);

  beforeAll(async () => {
    t = await createTenant('photos');
    other = await createTenant('photos-other');
    const people = ['layla', 'omar', 'huda'];
    for (const ext of people) {
      const r = await q(`INSERT INTO app.app_user (tenant_id, external_id, email, display_name) VALUES ($1, $2, $3, $4) RETURNING id`, [
        t.tenantId,
        ext,
        `${ext}@dir.example`,
        ext,
      ]);
      id[ext] = r.rows[0].id;
    }
    const o = await q(`INSERT INTO app.app_user (tenant_id, external_id, email, display_name) VALUES ($1, 'x', 'x@other.example', 'X') RETURNING id`, [other.tenantId]);
    id.outsider = o.rows[0].id;
    await q(`INSERT INTO app.user_photo (tenant_id, user_id, content_type, bytes) VALUES ($1, $2, 'image/png', $3)`, [other.tenantId, id.outsider, png]);
    const snapshot: DirectorySnapshot = {
      people: people.map((ext) => ({
        externalId: ext,
        displayName: ext,
        email: `${ext}@dir.example`,
        department: null,
        jobTitle: null,
        employeeId: null,
        officeLocation: null,
        enabled: true,
        managerExternalId: null,
      })),
      groups: [],
    };
    sync = new DirectorySyncService(database(), loadConfig());
    // Layla has a photo, Omar has none (404), Huda's request fails and is tried next time.
    sync.useReader(
      async () => snapshot,
      async (_s, ids) => {
        asked.push([...ids].sort());
        const m = new Map<string, DirectoryPhoto>();
        if (ids.includes('layla')) m.set('layla', { contentType: 'image/png', bytes: png });
        if (ids.includes('omar')) m.set('omar', null);
        return m;
      },
    );
    await q(
      `INSERT INTO app.tenant_idp (tenant_id, issuer, audience, jwks_uri, jit_company_id, directory_url) VALUES ($1, $2, 'api://x', $3, $4, 'https://graph.test/v1.0')`,
      [t.tenantId, `https://idp.test/${randomUUID()}`, 'https://idp.test/keys', t.companyA],
    );
  });
  afterAll(async () => {
    await closeDatabase();
    await closePools();
  });

  it('stores photos during sync, remembers who has none, and retries failures only', async () => {
    await sync.sync(t.tenantId, 'manual', null);
    const rows = (await q(`SELECT user_id, content_type, bytes IS NOT NULL AS has FROM app.user_photo WHERE tenant_id = $1 ORDER BY content_type NULLS LAST`, [t.tenantId])).rows;
    expect(rows).toEqual([
      { user_id: id.layla, content_type: 'image/png', has: true },
      { user_id: id.omar, content_type: null, has: false },
    ]);
    await sync.sync(t.tenantId, 'manual', null);
    // The fixture's own people (no photo answer either) are asked again too; Layla and Omar are not.
    const ours = asked.map((ids) => ids.filter((x) => ['layla', 'omar', 'huda'].includes(x)));
    expect(ours).toEqual([['huda', 'layla', 'omar'], ['huda']]);
  });

  it('serves photos as data URLs to anyone in the tenant, never across tenants', async () => {
    const c = new PhotoController();
    const r = await asUser(t, id.huda!, () => c.photos(`${id.layla},${id.omar},${id.outsider}`));
    expect(Object.keys(r.photos)).toEqual([id.layla]);
    expect(r.photos[id.layla!]).toBe(`data:image/png;base64,${png.toString('base64')}`);
    await expect(asUser(t, id.huda!, () => c.photos('not-an-id'))).rejects.toMatchObject({ response: { code: 'bad_ids' } });
  });
});
