import { randomUUID } from 'node:crypto';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import { SharedPlatformModule } from '../../src/platform/shared/shared.module';
import { KEY_SET_FACTORY } from '../../src/platform/shared/auth/token-verifier.service';
import { currentTx } from '../../src/platform/shared/database/request-context';
import { roleUrl } from './env';
import { pool, type TenantFixture } from './db';

export function setTestEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL_RW = roleUrl('app_rw');
  process.env.DATABASE_URL_WORKER = roleUrl('app_worker');
  process.env.DATABASE_SSL_MODE = 'disable';
  process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';
  process.env.PRINCIPAL_CACHE_TTL_SECONDS = '0';
  process.env.IDP_CACHE_TTL_SECONDS = '0';
}

/** A fake tenant IdP: its own key pair, issuer and JWKS. */
export class TestIdp {
  readonly issuer = `https://login.test.example/${randomUUID()}/v2.0`;
  readonly audience = 'api://unified-portal';
  readonly jwksUri = `${this.issuer}/keys`;
  private privateKey!: CryptoKey;
  publicJwk!: JWK;

  static async create(): Promise<TestIdp> {
    const idp = new TestIdp();
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    idp.privateKey = privateKey;
    idp.publicJwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    return idp;
  }

  async register(tenantId: string): Promise<void> {
    await pool('app_migrator').query(
      `INSERT INTO app.tenant_idp (tenant_id, issuer, audience, jwks_uri) VALUES ($1, $2, $3, $4)`,
      [tenantId, this.issuer, this.audience, this.jwksUri],
    );
  }

  token(oid: string, over: { audience?: string; expiresIn?: string; issuer?: string; claims?: Record<string, unknown> } = {}): Promise<string> {
    return new SignJWT({ ...over.claims, oid })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(over.issuer ?? this.issuer)
      .setAudience(over.audience ?? this.audience)
      .setIssuedAt()
      .setExpirationTime(over.expiresIn ?? '5m')
      .sign(this.privateKey);
  }
}

/** Grants a fixture user its company scope (as SCIM/group sync would). */
export async function provision(t: TenantFixture, userId: string, companyIds: string[], groupIds: string[] = [], roles: string[] = []) {
  const m = pool('app_migrator');
  for (const c of companyIds) {
    await m.query(`INSERT INTO app.app_user_company (tenant_id, user_id, company_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
      t.tenantId,
      userId,
      c,
    ]);
  }
  for (const g of groupIds) {
    await m.query(`INSERT INTO app.app_group_member (tenant_id, group_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
      t.tenantId,
      g,
      userId,
    ]);
  }
  for (const r of roles) {
    await m.query(`INSERT INTO app.app_role_grant (tenant_id, role, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
      t.tenantId,
      r,
      userId,
    ]);
  }
  const { rows } = await m.query<{ external_id: string }>(`SELECT external_id FROM app.app_user WHERE tenant_id = $1 AND id = $2`, [
    t.tenantId,
    userId,
  ]);
  return rows[0]!.external_id;
}

/** Test-only endpoint that writes through the request transaction. */
@Controller('test-tasks')
class TestTaskController {
  @Post()
  async create(@Body() body: { companyId: string; shortDescription: string; tenantId: string; openedBy: string }) {
    const tx = currentTx();
    const { rows } = await tx.query<{ id: string; number: string }>(
      `INSERT INTO app.task (tenant_id, company_id, sys_class_name, opened_by, state, short_description)
       VALUES (app.ctx_tenant(), $1, 'test_dummy', app.ctx_user(), 'open', $2) RETURNING id, number`,
      [body.companyId, body.shortDescription],
    );
    await tx.query(`INSERT INTO app.test_dummy (tenant_id, id) VALUES (app.ctx_tenant(), $1)`, [rows[0]!.id]);
    return rows[0];
  }
}

@Module({ controllers: [TestTaskController] })
class TestTaskModule {}

export async function createTestApp(idps: TestIdp[], extraImports: unknown[] = []): Promise<INestApplication> {
  setTestEnv();
  // Each IdP has its own JWKS, exactly as in production.
  const byUri = new Map(idps.map((i) => [i.jwksUri, createLocalJWKSet({ keys: [i.publicJwk] })]));
  const factory = (uri: string) => {
    const ks = byUri.get(uri);
    if (!ks) throw new Error(`No test JWKS for ${uri}`);
    return ks;
  };
  const moduleRef = await Test.createTestingModule({
    imports: [SharedPlatformModule, TestTaskModule, ...(extraImports as never[])],
  })
    .overrideProvider(KEY_SET_FACTORY)
    .useValue(factory)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error'] });
  app.setGlobalPrefix('api/v1');
  await app.init();
  return app;
}
