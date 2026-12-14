import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { DatabaseService } from '../shared/database/database.service';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid } from '../shared/errors/domain-error';
import { parseBody } from '../shared/http/validation';
import { type CalendarView, calendarInput, SlaService } from '../sla/public-api';
import { ACCENTS, CUSTOM_ACCENT } from './accents';

export interface Branding {
  portalName: string | null;
  portalNameAr: string | null;
  accent: string;
  /** Changes with each upload; null when there is no logo. */
  logoVersion: string | null;
}

export interface TenantSettingsView extends Branding {
  slug: string;
  customDomain: string | null;
  domainToken: string | null;
  domainVerifiedAt: string | null;
  calendar: { timezone: string; workingHours: Record<string, [string, string][]>; holidays: { day: string; name: string }[] } | null;
  version: number;
}

const optionalName = z
  .string()
  .trim()
  .max(80)
  .transform((s) => s || null)
  .nullable();

const brandingInput = z
  .object({ portalName: optionalName.optional(), portalNameAr: optionalName.optional(), accent: z.union([z.enum(ACCENTS), z.string().trim().toLowerCase().regex(CUSTOM_ACCENT)]).optional() })
  .strict();
const domainInput = z.object({ domain: z.string().trim().toLowerCase().max(253).nullable() }).strict();
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((u) => u.startsWith('https://'), 'Use an https:// address');
const signInTest = z.object({ issuer: httpsUrl }).strict();
const signInInput = z
  .object({
    issuer: httpsUrl,
    audience: z.string().trim().min(3).max(500),
    clientId: z.string().trim().regex(/^[A-Za-z0-9._:-]{3,200}$/, 'Use the application (client) id as the provider shows it'),
    scope: z.string().trim().regex(/^[A-Za-z0-9._:/ -]{3,500}$/, 'Use the scope as the provider shows it, like api://…/access_as_user'),
    subjectClaim: z.string().trim().regex(/^[a-z_]{2,40}$/).default('oid'),
    directoryUrl: httpsUrl.nullable().default(null),
    version: z.number().int().min(1),
  })
  .strict();

export interface SignInSettings {
  id: string;
  protocol: string;
  issuer: string;
  audience: string;
  jwksUri: string;
  subjectClaim: string;
  clientId: string | null;
  scope: string | null;
  jitProvisioning: boolean;
  directoryUrl: string | null;
  active: boolean;
  version: number;
  updatedAt: string;
}

export interface SignInTest {
  ok: boolean;
  /** What the provider published, when it answered. */
  jwksUri: string | null;
  authorizationEndpoint: string | null;
  keys: number;
  /** Why it failed, in plain words. */
  error: string | null;
}
export const LOGO_MAX_BYTES = 262_144;

/** Checks the first bytes, so the stored type is what the file really is. */
function sniff(data: Buffer): string | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Tenant settings in the Studio: portal name, logo and brand colour, custom domain,
 * working week and holidays. Everyone in the tenant reads the branding; tenant-wide
 * Studio admins change settings (RLS enforces it too).
 */
@Injectable()
export class TenantSettingsService {
  /** DNS lookup, replaceable in tests. */
  lookupTxt: (name: string) => Promise<string[][]> = resolveTxt;
  /** HTTP for the identity provider check, replaceable in tests. */
  fetchFn: typeof fetch = (...a) => fetch(...a);

  constructor(
    private readonly db: DatabaseService,
    private readonly sla: SlaService,
  ) {}

  async get(): Promise<TenantSettingsView> {
    await this.requireAdmin();
    const { tenantId } = currentDbContext();
    const { rows } = await currentTx().query(
      `SELECT t.slug, s.portal_name, s.portal_name_ar, coalesce(s.accent, 'masar') AS accent, s.custom_domain, s.domain_token,
              s.domain_verified_at, coalesce(s.version, 0) AS version,
              (SELECT to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') FROM app.tenant_logo l WHERE l.tenant_id = t.id) AS logo_version
         FROM app.tenant t LEFT JOIN app.tenant_settings s ON s.tenant_id = t.id WHERE t.id = $1`,
      [tenantId],
    );
    const r = rows[0]!;
    const cal = await this.sla.defaultCalendar();
    return {
      slug: r.slug,
      portalName: r.portal_name,
      portalNameAr: r.portal_name_ar,
      accent: r.accent,
      logoVersion: r.logo_version,
      customDomain: r.custom_domain,
      domainToken: r.domain_token,
      domainVerifiedAt: r.domain_verified_at?.toISOString() ?? null,
      calendar: cal ? { timezone: cal.timezone, workingHours: cal.workingHours as Record<string, [string, string][]>, holidays: cal.holidays } : null,
      version: Number(r.version),
    };
  }

  async setBranding(input: unknown): Promise<TenantSettingsView> {
    await this.requireAdmin();
    const a = parseBody(brandingInput, input);
    const { tenantId, userId } = currentDbContext();
    await this.ensureRow();
    await currentTx().query(
      `UPDATE app.tenant_settings
          SET portal_name = CASE WHEN $2 THEN $3 ELSE portal_name END,
              portal_name_ar = CASE WHEN $4 THEN $5 ELSE portal_name_ar END,
              accent = coalesce($6, accent), updated_by = $7
        WHERE tenant_id = $1`,
      [tenantId, a.portalName !== undefined, a.portalName ?? null, a.portalNameAr !== undefined, a.portalNameAr ?? null, a.accent ?? null, userId],
    );
    return this.get();
  }

  async setLogo(contentType: string | undefined, data: Buffer): Promise<TenantSettingsView> {
    await this.requireAdmin();
    if (data.length === 0) throw invalid('logo_empty', 'Choose an image file');
    if (data.length > LOGO_MAX_BYTES) throw invalid('logo_too_large', 'The logo must be 256 KB or smaller');
    const type = sniff(data);
    if (!type || !LOGO_TYPES.has(type) || (contentType && contentType.split(';')[0]!.trim() !== type)) {
      throw invalid('logo_type', 'The logo must be a PNG, JPEG or WebP image');
    }
    const { tenantId, userId } = currentDbContext();
    await this.ensureRow();
    await currentTx().query(
      `INSERT INTO app.tenant_logo (tenant_id, content_type, data) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()`,
      [tenantId, type, data],
    );
    await currentTx().query(`UPDATE app.tenant_settings SET logo_updated_at = now(), updated_by = $2 WHERE tenant_id = $1`, [tenantId, userId]);
    return this.get();
  }

  async removeLogo(): Promise<TenantSettingsView> {
    await this.requireAdmin();
    const { tenantId, userId } = currentDbContext();
    await currentTx().query(`DELETE FROM app.tenant_logo WHERE tenant_id = $1`, [tenantId]);
    await currentTx().query(`UPDATE app.tenant_settings SET logo_updated_at = NULL, updated_by = $2 WHERE tenant_id = $1`, [tenantId, userId]);
    return this.get();
  }

  /** Sets (or clears) the custom domain; a new domain needs DNS verification before it is used. */
  async setDomain(input: unknown): Promise<TenantSettingsView> {
    await this.requireAdmin();
    const { domain } = parseBody(domainInput, input);
    const { tenantId, userId } = currentDbContext();
    const host = domain ? domain.replace(/\.$/, '') : null;
    if (host && (!HOST.test(host) || host.length > 253)) throw invalid('domain_invalid', 'Enter a host name such as portal.example.com');
    if (host) {
      const taken = await currentTx().query<{ taken: boolean }>(`SELECT app.domain_taken($1) AS taken`, [host]);
      if (taken.rows[0]?.taken) throw conflict('domain_taken', 'Another organisation already uses this domain');
    }
    await this.ensureRow();
    await currentTx().query(
      `UPDATE app.tenant_settings
          SET custom_domain = $2,
              domain_token = CASE WHEN $2::text IS NULL THEN NULL WHEN custom_domain IS DISTINCT FROM $2 THEN $3 ELSE domain_token END,
              domain_verified_at = CASE WHEN custom_domain IS DISTINCT FROM $2 THEN NULL ELSE domain_verified_at END,
              updated_by = $4
        WHERE tenant_id = $1`,
      [tenantId, host, `portal-verify=${randomBytes(16).toString('hex')}`, userId],
    );
    return this.get();
  }

  /** Looks for the TXT record at _portal-verify.<domain>; marks the domain verified when it matches. */
  async verifyDomain(): Promise<TenantSettingsView & { found: boolean }> {
    await this.requireAdmin();
    const s = await this.get();
    if (!s.customDomain || !s.domainToken) throw invalid('domain_missing', 'Set a domain first');
    const records = await this.lookupTxt(`_portal-verify.${s.customDomain}`).catch(() => [] as string[][]);
    const found = records.some((parts) => parts.join('') === s.domainToken);
    if (found && !s.domainVerifiedAt) {
      await currentTx().query(`UPDATE app.tenant_settings SET domain_verified_at = now() WHERE tenant_id = $1 AND custom_domain = $2`, [
        currentDbContext().tenantId,
        s.customDomain,
      ]);
    }
    return { ...(await this.get()), found };
  }

  async setCalendar(input: unknown): Promise<TenantSettingsView> {
    await this.requireAdmin();
    const a = parseBody(z.object({ timezone: z.string().min(1).max(64), workingHours: z.record(z.string(), z.unknown()) }).strict(), input);
    await this.sla.setDefaultCalendar(a as { timezone: string; workingHours: never });
    return this.get();
  }

  async setHoliday(input: unknown): Promise<TenantSettingsView> {
    await this.requireAdmin();
    const a = parseBody(z.object({ day: z.string(), name: z.string() }).strict(), input);
    await this.sla.setHoliday(a.day, a.name);
    return this.get();
  }

  async removeHoliday(day: string): Promise<TenantSettingsView> {
    await this.requireAdmin();
    await this.sla.removeHoliday(day);
    return this.get();
  }

  async otherCalendars(): Promise<CalendarView[]> {
    await this.requireAdmin();
    return this.sla.otherCalendars();
  }

  async saveOtherCalendar(id: string | null, input: unknown): Promise<CalendarView[]> {
    await this.requireAdmin();
    return this.sla.saveOtherCalendar(id, parseBody(calendarInput, input));
  }

  async removeOtherCalendar(id: string): Promise<CalendarView[]> {
    await this.requireAdmin();
    return this.sla.removeOtherCalendar(id);
  }

  // ---------------------------------------------------------------- before sign-in (no tenant context)

  async publicBranding(slug: string): Promise<Branding | null> {
    const { rows } = await this.db.query<{ portal_name: string | null; portal_name_ar: string | null; accent: string; logo_version: string | null }>(
      'rw',
      'SELECT * FROM app.public_branding($1)',
      [slug],
    );
    const r = rows[0];
    return r ? { portalName: r.portal_name, portalNameAr: r.portal_name_ar, accent: r.accent, logoVersion: r.logo_version } : null;
  }

  async publicLogo(slug: string): Promise<{ contentType: string; data: Buffer } | null> {
    const { rows } = await this.db.query<{ content_type: string; data: Buffer }>('rw', 'SELECT * FROM app.public_logo($1)', [slug]);
    return rows[0] ? { contentType: rows[0].content_type, data: rows[0].data } : null;
  }

  async slugForHost(host: string): Promise<string | null> {
    const { rows } = await this.db.query<{ slug: string | null }>('rw', 'SELECT app.tenant_slug_for_domain($1) AS slug', [host]);
    return rows[0]?.slug ?? null;
  }

  private async ensureRow(): Promise<void> {
    const { tenantId } = currentDbContext();
    await currentTx().query(`INSERT INTO app.tenant_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [tenantId]);
  }

  // ---------------------------------------------------------------- sign-in (P6a)

  async signIn(): Promise<SignInSettings | null> {
    await this.requireAdmin();
    const { rows } = await currentTx().query<{
      id: string;
      protocol: string;
      issuer: string;
      audience: string;
      jwks_uri: string;
      subject_claim: string;
      portal_client_id: string | null;
      portal_scope: string | null;
      jit_provisioning: boolean;
      directory_url: string | null;
      active: boolean;
      version: number;
      updated_at: Date;
    }>(`SELECT * FROM app.signin_settings($1)`, [currentDbContext().tenantId]);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      protocol: r.protocol,
      issuer: r.issuer,
      audience: r.audience,
      jwksUri: r.jwks_uri,
      subjectClaim: r.subject_claim,
      clientId: r.portal_client_id,
      scope: r.portal_scope,
      jitProvisioning: r.jit_provisioning,
      directoryUrl: r.directory_url,
      active: r.active,
      version: r.version,
      updatedAt: r.updated_at.toISOString(),
    };
  }

  /**
   * Asks the provider for its OpenID configuration and signing keys, the way sign-in will:
   * the issuer must answer, name itself the same, and publish at least one key.
   */
  async testSignIn(input: unknown): Promise<SignInTest> {
    const { issuer } = parseBody(signInTest, input);
    await this.requireAdmin();
    return this.discover(issuer);
  }

  /** Saves the sign-in settings once the provider answers; the signing keys address comes from it. */
  async saveSignIn(input: unknown): Promise<SignInSettings> {
    const p = parseBody(signInInput, input);
    await this.requireAdmin();
    const now = await this.signIn();
    if (!now) throw invalid('signin_not_set_up', 'This organisation has no identity provider yet; it is set up with the deployment');
    const test = await this.discover(p.issuer);
    if (!test.ok || !test.jwksUri) throw invalid('signin_provider_unreachable', test.error ?? 'The provider did not answer');
    try {
      await currentTx().query(`SELECT app.signin_save($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [
        currentDbContext().tenantId,
        now.id,
        p.version,
        p.issuer,
        p.audience,
        test.jwksUri,
        p.clientId,
        p.scope,
        p.subjectClaim,
        p.directoryUrl,
      ]);
    } catch (e) {
      if (isPgError(e, '40001')) throw conflict('signin_changed', 'Someone else changed the sign-in settings; reload and try again');
      if (isPgError(e, '23505')) throw conflict('signin_issuer_taken', 'Another organisation already signs in with this provider');
      if (isPgError(e, '23514')) throw invalid('signin_invalid', 'One of the values is not accepted');
      throw e;
    }
    return (await this.signIn())!;
  }

  private async discover(issuer: string): Promise<SignInTest> {
    const fail = (error: string, part: Partial<SignInTest> = {}): SignInTest => ({ ok: false, jwksUri: null, authorizationEndpoint: null, keys: 0, error, ...part });
    const get = async (url: string) => {
      const res = await this.fetchFn(url, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`${url} answered ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    };
    let config: Record<string, unknown>;
    try {
      config = await get(`${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`);
    } catch (e) {
      return fail(`The provider did not answer: ${(e as Error).message}`);
    }
    const jwksUri = typeof config.jwks_uri === 'string' ? config.jwks_uri : null;
    const authorizationEndpoint = typeof config.authorization_endpoint === 'string' ? config.authorization_endpoint : null;
    if (typeof config.issuer !== 'string' || config.issuer.replace(/\/+$/, '') !== issuer.replace(/\/+$/, '')) {
      return fail(`The provider calls itself ${String(config.issuer)}; use exactly that as the issuer`, { jwksUri, authorizationEndpoint });
    }
    if (!jwksUri?.startsWith('https://')) return fail('The provider publishes no https signing keys address', { authorizationEndpoint });
    try {
      const jwks = await get(jwksUri);
      const keys = Array.isArray(jwks.keys) ? jwks.keys.length : 0;
      if (!keys) return fail('The provider publishes no signing keys', { jwksUri, authorizationEndpoint });
      return { ok: true, jwksUri, authorizationEndpoint, keys, error: null };
    } catch (e) {
      return fail(`The signing keys could not be read: ${(e as Error).message}`, { jwksUri, authorizationEndpoint });
    }
  }

  private async requireAdmin(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>('SELECT app.ctx_is_people_admin() AS ok');
    if (!rows[0]?.ok) throw forbidden('settings_admin_required', 'Only tenant-wide Studio admins change organisation settings');
  }
}
