/**
 * Which organisation (tenant) the portal signs in to. The platform is SaaS:
 * production hosts are <tenant>.<portal domain>; elsewhere (local, test) the
 * tenant comes from ?tenant=<slug> or the build default. The choice is kept for
 * the browser session so the sign-in redirect comes back to the same tenant.
 */
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
const KEY = 'portal.tenant';

export function resolveTenantSlug(loc: Location = window.location): string | null {
  const fromQuery = new URLSearchParams(loc.search).get('tenant');
  if (fromQuery && SLUG.test(fromQuery)) {
    sessionStorage.setItem(KEY, fromQuery);
    return fromQuery;
  }
  const baseDomain = import.meta.env.VITE_PORTAL_BASE_DOMAIN as string | undefined;
  if (baseDomain && loc.hostname.endsWith(`.${baseDomain}`)) {
    const sub = loc.hostname.slice(0, -(baseDomain.length + 1));
    if (SLUG.test(sub)) return sub;
  }
  const stored = sessionStorage.getItem(KEY);
  if (stored && SLUG.test(stored)) return stored;
  const fallback = import.meta.env.VITE_DEFAULT_TENANT as string | undefined;
  return fallback && SLUG.test(fallback) ? fallback : null;
}

/** A verified custom domain (portal.example.com) names its organisation through the API. */
export async function tenantForHost(loc: Location = window.location): Promise<string | null> {
  if (loc.hostname === 'localhost' || /^[\d.]+$/.test(loc.hostname)) return null;
  try {
    const res = await fetch(`/api/v1/public/tenant-for-host?host=${encodeURIComponent(loc.hostname)}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const { tenant } = (await res.json()) as { tenant: string };
    if (!SLUG.test(tenant)) return null;
    sessionStorage.setItem(KEY, tenant);
    return tenant;
  } catch {
    return null;
  }
}
