import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, decodeJwt, type JWTPayload, jwtVerify } from 'jose';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import type { Principal } from './principal';
import { TtlCache } from './ttl-cache';

interface IdpConfig {
  tenant_id: string;
  audience: string;
  jwks_uri: string;
  subject_claim: string;
}

interface PrincipalRow {
  user_id: string;
  company_ids: string[];
  group_ids: string[];
  roles: string[];
}

export type KeySetFactory = (jwksUri: string) => Parameters<typeof jwtVerify>[1];

export const KEY_SET_FACTORY = Symbol('KEY_SET_FACTORY');

/**
 * Verifies OIDC access tokens issued by a tenant's own IdP (Entra ID or any
 * OIDC provider) and resolves the platform principal.
 *   1. The unverified issuer selects the tenant_idp row (tenant, audience, JWKS).
 *   2. The signature, issuer, audience and lifetime are verified against that JWKS.
 *   3. The subject claim maps to app_user.external_id inside that tenant. On a
 *      principal-cache miss app.provision_principal() creates the user at first
 *      sign-in (when the IdP allows it), refreshes name and email, and syncs
 *      IdP group memberships from the groups claim.
 * The issuer is only trusted after step 2; an unknown issuer is rejected before
 * any network call.
 */
@Injectable()
export class TokenVerifierService {
  private readonly idpCache: TtlCache<IdpConfig | null>;
  private readonly principalCache: TtlCache<Principal | null>;
  private readonly keySets = new Map<string, Parameters<typeof jwtVerify>[1]>();

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(KEY_SET_FACTORY) private readonly keySetFactory: KeySetFactory,
  ) {
    this.idpCache = new TtlCache(config.IDP_CACHE_TTL_SECONDS * 1000, 1000);
    this.principalCache = new TtlCache(config.PRINCIPAL_CACHE_TTL_SECONDS * 1000, 50_000);
  }

  async verify(token: string): Promise<Principal> {
    let unverified: JWTPayload;
    try {
      unverified = decodeJwt(token);
    } catch {
      throw new UnauthorizedException('Malformed token');
    }
    if (typeof unverified.iss !== 'string') throw new UnauthorizedException('Token has no issuer');

    const idp = await this.resolveIdp(unverified.iss);
    if (!idp) throw new UnauthorizedException('Unknown issuer');

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.keySet(idp.jwks_uri), {
        issuer: unverified.iss,
        audience: idp.audience,
        algorithms: ['RS256', 'PS256', 'ES256'],
        clockTolerance: this.config.AUTH_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'iat', idp.subject_claim],
      }));
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
    const subject = payload[idp.subject_claim];
    if (typeof subject !== 'string' || subject.length === 0) throw new UnauthorizedException('Token has no subject');

    const principal = await this.resolvePrincipal(idp.tenant_id, unverified.iss, subject, payload);
    if (!principal) throw new UnauthorizedException('User is not provisioned or inactive');
    return principal;
  }

  /** Drops cached membership so a revocation applies on the next request. */
  evictPrincipal(tenantId: string, externalId: string): void {
    this.principalCache.delete(`${tenantId}:${externalId}`);
  }

  private keySet(jwksUri: string): Parameters<typeof jwtVerify>[1] {
    let ks = this.keySets.get(jwksUri);
    if (!ks) {
      ks = this.keySetFactory(jwksUri);
      this.keySets.set(jwksUri, ks);
    }
    return ks;
  }

  private async resolveIdp(issuer: string): Promise<IdpConfig | null> {
    const cached = this.idpCache.get(issuer);
    if (cached !== undefined) return cached;
    const { rows } = await this.db.query<IdpConfig>('rw', 'SELECT * FROM app.resolve_idp($1)', [issuer]);
    const value = rows[0] ?? null;
    this.idpCache.set(issuer, value);
    return value;
  }

  private async resolvePrincipal(tenantId: string, issuer: string, externalId: string, claims: JWTPayload): Promise<Principal | null> {
    const key = `${tenantId}:${externalId}`;
    const cached = this.principalCache.get(key);
    if (cached !== undefined) return cached;
    const c = identityClaims(claims);
    const { rows } = await this.db.query<PrincipalRow>('rw', 'SELECT * FROM app.provision_principal($1, $2, $3, $4, $5)', [
      issuer,
      externalId,
      c.email,
      c.name,
      c.groups,
    ]);
    const row = rows[0];
    if (row && c.profile) await this.db.query('rw', 'SELECT app.provision_profile($1, $2, $3)', [issuer, externalId, JSON.stringify(c.profile)]);
    const value: Principal | null = row
      ? { tenantId, userId: row.user_id, externalId, companyIds: row.company_ids, groupIds: row.group_ids, roles: row.roles }
      : null;
    this.principalCache.set(key, value);
    return value;
  }
}

/**
 * Identity claims used for first-sign-in provisioning. Entra ID v2 access tokens
 * carry preferred_username (usually the UPN, an email-shaped name); v1 tokens
 * carry upn. groups is absent when not configured or on overage (too many
 * groups); null then means "leave memberships as they are".
 */
export function identityClaims(p: JWTPayload): { email: string | null; name: string | null; groups: string[] | null; profile: Record<string, string> | null } {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const email = [p.email, p.preferred_username, p.upn].map(str).find((v) => v !== null && /^[^@\s]+@[^@\s]+$/.test(v)) ?? null;
  const groups = Array.isArray(p.groups) && p.groups.every((g) => typeof g === 'string') ? (p.groups as string[]).slice(0, 1000) : null;
  // Employee attributes for read-only auto-filled form fields (Entra optional / mapped claims).
  const first = (...keys: string[]) => keys.map((k) => str(p[k])).find((v) => v !== null) ?? null;
  const entries = Object.entries({
    employeeId: first('employeeid', 'employee_id', 'employeeId'),
    department: first('department'),
    branch: first('branch', 'office_location', 'officeLocation'),
    jobTitle: first('jobtitle', 'job_title', 'jobTitle'),
  }).filter((e): e is [string, string] => e[1] !== null);
  return { email, name: str(p.name), groups, profile: entries.length ? Object.fromEntries(entries) : null };
}

export const remoteKeySetFactory: KeySetFactory = (jwksUri) =>
  createRemoteJWKSet(new URL(jwksUri), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 });
