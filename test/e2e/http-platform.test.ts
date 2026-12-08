import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, createTenant, pool, type TenantFixture } from '../support/db';
import { createTestApp, provision, TestIdp } from '../support/app';

describe('HTTP platform: SSO, request transaction, idempotency', () => {
  let app: INestApplication;
  let idp: TestIdp;
  let idp2: TestIdp;
  let t: TenantFixture;
  let t2: TenantFixture;
  let aliceOid: string;
  let carolOid: string;
  let t2AliceOid: string;

  beforeAll(async () => {
    t = await createTenant('http');
    t2 = await createTenant('http2');
    idp = await TestIdp.create();
    idp2 = await TestIdp.create();
    await idp.register(t.tenantId);
    await idp2.register(t2.tenantId);
    aliceOid = await provision(t, t.alice, [t.companyA]);
    carolOid = await provision(t, t.carol, [t.companyB]);
    t2AliceOid = await provision(t2, t2.alice, [t2.companyA]);
    app = await createTestApp([idp, idp2]);
  });
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  const http = () => request(app.getHttpServer());
  const post = (token: string, body: object, key: string | null = randomUUID()) => {
    const r = http().post('/api/v1/test-tasks').set('Authorization', `Bearer ${token}`);
    if (key) r.set('Idempotency-Key', key);
    return r.send(body);
  };
  const countTasks = async (desc: string) =>
    (await pool('app_migrator').query(`SELECT count(*)::int AS n FROM app.task WHERE short_description = $1`, [desc])).rows[0].n;

  it('serves health without a token', async () => {
    await http().get('/api/v1/health').expect(200, { status: 'ok' });
  });

  it('rejects missing, foreign, wrong-audience and expired tokens', async () => {
    await http().post('/api/v1/test-tasks').send({}).expect(401);
    const stranger = await TestIdp.create(); // not registered for any tenant
    await post(await stranger.token(aliceOid), {}).expect(401);
    await post(await idp.token(aliceOid, { audience: 'api://other' }), {}).expect(401);
    await post(await idp.token(aliceOid, { expiresIn: '-5m' }), {}).expect(401);
    await post(await idp.token('not-provisioned'), {}).expect(401);
  });

  it('rejects a token signed by tenant 2 that claims tenant 1 issuer', async () => {
    // idp2 signs, but claims idp's issuer: signature check against idp's keys must fail.
    const forged = await idp2.token(aliceOid, { issuer: idp.issuer });
    const res = await post(forged, { companyId: t.companyA, shortDescription: 'forged' });
    expect([401]).toContain(res.status);
  });

  it('requires an Idempotency-Key on POST', async () => {
    await post(await idp.token(aliceOid), { companyId: t.companyA, shortDescription: 'no key' }, null).expect(400);
  });

  it('creates once and replays the stored response for the same key', async () => {
    const token = await idp.token(aliceOid);
    const key = randomUUID();
    const body = { companyId: t.companyA, shortDescription: `idem-${key}` };
    const first = await post(token, body, key).expect(201);
    const second = await post(token, body, key).expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await countTasks(body.shortDescription)).toBe(1);
  });

  it('rejects the same key with a different payload', async () => {
    const token = await idp.token(aliceOid);
    const key = randomUUID();
    await post(token, { companyId: t.companyA, shortDescription: `a-${key}` }, key).expect(201);
    await post(token, { companyId: t.companyA, shortDescription: `b-${key}` }, key).expect(422);
  });

  it('creates exactly one task from 10 concurrent duplicates', async () => {
    const token = await idp.token(aliceOid);
    const key = randomUUID();
    const body = { companyId: t.companyA, shortDescription: `burst-${key}` };
    const results = await Promise.all(Array.from({ length: 10 }, () => post(token, body, key)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await countTasks(body.shortDescription)).toBe(1);
  });

  it('enforces company scope from the SSO principal (RLS -> 403)', async () => {
    const res = await post(await idp.token(aliceOid), { companyId: t.companyB, shortDescription: 'wrong company' });
    expect(res.status).toBe(403);
    await post(await idp.token(carolOid), { companyId: t.companyB, shortDescription: `carol-${randomUUID()}` }).expect(201);
  });

  it('keeps tenants apart: tenant 2 user cannot write into tenant 1 companies', async () => {
    const res = await post(await idp2.token(t2AliceOid), { companyId: t.companyA, shortDescription: 'cross tenant' });
    expect([403, 422]).toContain(res.status);
    expect(await countTasks('cross tenant')).toBe(0);
  });

  it('rolls back everything, including the key, when the handler fails', async () => {
    const token = await idp.token(aliceOid);
    const key = randomUUID();
    await post(token, { companyId: t.companyA, shortDescription: '' }, key).expect(422);
    await post(token, { companyId: t.companyA, shortDescription: `fixed-${key}` }, key).expect(201);
  });
});
