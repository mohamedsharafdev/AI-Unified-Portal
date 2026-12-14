import { z } from 'zod';

/** A person as the directory has them (Microsoft Graph user, the fields the portal uses). */
export interface DirectoryPerson {
  externalId: string;
  displayName: string;
  email: string;
  department: string | null;
  jobTitle: string | null;
  employeeId: string | null;
  officeLocation: string | null;
  enabled: boolean;
  managerExternalId: string | null;
  /** The extra attributes asked for (profile fields), by their source path; absent when empty. */
  attributes?: Record<string, string>;
}

export interface DirectoryGroup {
  externalId: string;
  name: string;
  memberExternalIds: string[];
}

export interface DirectorySnapshot {
  people: DirectoryPerson[];
  groups: DirectoryGroup[];
}

/** A directory photo, or null when the person has none. */
export type DirectoryPhoto = { contentType: 'image/jpeg' | 'image/png'; bytes: Buffer } | null;

export const PHOTO_MAX_BYTES = 102_400;

export interface DirectorySource {
  issuer: string;
  directoryUrl: string;
  /** Extra user attributes to read, as source paths (mobilePhone, onPremisesExtensionAttributes.extensionAttribute1). */
  attributes?: string[];
}

/** A source path's value on a Graph user (one level down at most), as text; null when empty. */
export function attributeValue(user: Record<string, unknown>, path: string): string | null {
  const [top, sub] = path.split('.') as [string, string | undefined];
  let v: unknown = user[top];
  if (sub !== undefined) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[sub] : undefined;
  if (Array.isArray(v)) v = v.filter((x) => typeof x === 'string').join(', ');
  if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : null;
}

const attributesOf = (u: Record<string, unknown>, paths: string[]): Record<string, string> | undefined => {
  if (!paths.length) return undefined;
  const out: Record<string, string> = {};
  for (const p of paths) {
    const v = attributeValue(u, p);
    if (v !== null) out[p] = v;
  }
  return out;
};

const graphUser = z.object({
  id: z.string().min(1).max(200),
  displayName: z.string().nullish(),
  mail: z.string().nullish(),
  userPrincipalName: z.string().nullish(),
  department: z.string().nullish(),
  jobTitle: z.string().nullish(),
  employeeId: z.string().nullish(),
  officeLocation: z.string().nullish(),
  accountEnabled: z.boolean().nullish(),
  manager: z.object({ id: z.string() }).nullish(),
}).passthrough();
const graphGroup = z.object({
  id: z.string().min(1).max(200),
  displayName: z.string().nullish(),
  members: z.array(z.object({ id: z.string(), '@odata.type': z.string().optional() })).nullish(),
});
const page = <T extends z.ZodTypeAny>(item: T) => z.object({ value: z.array(item), '@odata.nextLink': z.string().optional() });

const MAX_PAGES = 500;
const clean = (v: string | null | undefined, max = 200): string | null => {
  const s = (v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

/**
 * Reads people, their managers and groups from Microsoft Graph with the portal's app
 * registration (client credentials against the tenant's IdP). The local stack points
 * at the test IdP, which serves the same shapes.
 */
export class GraphDirectoryClient {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async snapshot(source: DirectorySource): Promise<DirectorySnapshot> {
    const token = await this.token(source);
    const base = source.directoryUrl.replace(/\/+$/, '');
    const extra = [...new Set((source.attributes ?? []).map((a) => a.split('.')[0]!))];
    const select = ['id,displayName,mail,userPrincipalName,department,jobTitle,employeeId,officeLocation,accountEnabled', ...extra].join(',');
    const users = await this.all(`${base}/users?$select=${select}&$expand=manager($select=id)&$top=999`, token, graphUser);
    const groups = await this.all(`${base}/groups?$select=id,displayName&$expand=members($select=id)&$top=999`, token, graphGroup);
    const people: DirectoryPerson[] = [];
    for (const u of users) {
      const email = clean(u.mail ?? u.userPrincipalName, 320)?.toLowerCase() ?? null;
      if (!email || !email.includes('@')) continue;
      people.push({
        externalId: u.id,
        displayName: clean(u.displayName) ?? email,
        email,
        department: clean(u.department),
        jobTitle: clean(u.jobTitle),
        employeeId: clean(u.employeeId),
        officeLocation: clean(u.officeLocation),
        enabled: u.accountEnabled !== false,
        managerExternalId: u.manager?.id ?? null,
        attributes: attributesOf(u, source.attributes ?? []),
      });
    }
    return {
      people,
      groups: groups.map((g) => ({
        externalId: g.id,
        name: clean(g.displayName) ?? g.id,
        memberExternalIds: (g.members ?? []).filter((m) => !m['@odata.type'] || m['@odata.type'] === '#microsoft.graph.user').map((m) => m.id),
      })),
    };
  }

  /**
   * The 96x96 photos of the given people (Graph: /users/{id}/photos/96x96/$value). Needs
   * ProfilePhoto.Read.All or User.Read.All on the app registration. A person with no photo
   * (404) maps to null; any other failure leaves the person out, to be tried next time.
   */
  async photos(source: DirectorySource, externalIds: string[]): Promise<Map<string, DirectoryPhoto>> {
    const out = new Map<string, DirectoryPhoto>();
    if (!externalIds.length) return out;
    const token = await this.token(source);
    const base = source.directoryUrl.replace(/\/+$/, '');
    const queue = [...externalIds];
    const one = async (id: string) => {
      const res = await this.fetchFn(`${base}/users/${encodeURIComponent(id)}/photos/96x96/$value`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) return out.set(id, null);
      if (!res.ok) return;
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      const bytes = Buffer.from(await res.arrayBuffer());
      if ((type !== 'image/jpeg' && type !== 'image/png') || bytes.length === 0 || bytes.length > PHOTO_MAX_BYTES) return out.set(id, null);
      out.set(id, { contentType: type, bytes });
    };
    // A few at a time: Graph throttles bursts.
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let id = queue.shift(); id; id = queue.shift()) await one(id).catch(() => undefined);
      }),
    );
    return out;
  }

  private async token(source: DirectorySource): Promise<string> {
    const discovery = await this.json(`${source.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, {});
    const tokenEndpoint = z.object({ token_endpoint: z.string().url() }).parse(discovery).token_endpoint;
    const scope = `${new URL(source.directoryUrl).origin}/.default`;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret, scope });
    const res = await this.fetchFn(tokenEndpoint, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!res.ok) throw new Error(`Directory sign-in failed (${res.status})`);
    return z.object({ access_token: z.string().min(1) }).parse(await res.json()).access_token;
  }

  private async all<T extends z.ZodTypeAny>(first: string, token: string, item: T): Promise<z.infer<T>[]> {
    const out: z.infer<T>[] = [];
    let next: string | undefined = first;
    const origin = new URL(first).origin;
    for (let i = 0; next && i < MAX_PAGES; i++) {
      // Only follow links on the same host: a nextLink elsewhere would leak the token.
      if (new URL(next).origin !== origin) throw new Error('Directory paging left the directory host');
      const p = page(item).parse(await this.json(next, { Authorization: `Bearer ${token}` }));
      out.push(...(p.value as z.infer<T>[]));
      next = p['@odata.nextLink'];
    }
    return out;
  }

  private async json(url: string, headers: Record<string, string>): Promise<unknown> {
    const res = await this.fetchFn(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Directory request failed (${res.status} ${new URL(url).pathname})`);
    return res.json();
  }
}
