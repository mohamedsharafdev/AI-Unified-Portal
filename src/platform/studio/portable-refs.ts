/**
 * Definitions refer to users, groups and companies by id. Ids differ between
 * environments (Dev, Test, Prod), so exported packages carry stable references
 * instead, and import resolves them back:
 *   groupId / assignToGroupId  <->  group / assignToGroup   (IdP group id when synced, else the group name)
 *   userId                     <->  user                    (email)
 *   companyId                  <->  company                 (company code)
 * The rule is by property name, so it covers approver rules, audiences and
 * type settings alike, including ones added later.
 */
export type RefKind = 'group' | 'user' | 'company';

export const ID_TO_REF: Record<string, { ref: string; kind: RefKind }> = {
  groupId: { ref: 'group', kind: 'group' },
  assignToGroupId: { ref: 'assignToGroup', kind: 'group' },
  userId: { ref: 'user', kind: 'user' },
  companyId: { ref: 'company', kind: 'company' },
};
const REF_TO_ID: Record<string, { id: string; kind: RefKind }> = Object.fromEntries(
  Object.entries(ID_TO_REF).map(([id, { ref, kind }]) => [ref, { id, kind }]),
);

type Visit = (kind: RefKind, value: string, path: string) => void;

function walk(node: unknown, keys: Record<string, { kind: RefKind }>, visit: Visit, path = ''): void {
  if (Array.isArray(node)) return node.forEach((x, i) => walk(x, keys, visit, path ? `${path}.${i}` : String(i)));
  if (typeof node !== 'object' || node === null) return;
  for (const [k, v] of Object.entries(node)) {
    const p = path ? `${path}.${k}` : k;
    if (keys[k] && typeof v === 'string') visit(keys[k].kind, v, p);
    else walk(v, keys, visit, p);
  }
}

function rewrite(node: unknown, map: Record<string, { to: string; kind: RefKind }>, lookup: (kind: RefKind, v: string) => string | undefined): unknown {
  if (Array.isArray(node)) return node.map((x) => rewrite(x, map, lookup));
  if (typeof node !== 'object' || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    const m = map[k];
    if (m && typeof v === 'string') out[m.to] = lookup(m.kind, v) ?? v;
    else out[k] = rewrite(v, map, lookup);
  }
  return out;
}

export function collectIds(node: unknown): Record<RefKind, Set<string>> {
  const out: Record<RefKind, Set<string>> = { group: new Set(), user: new Set(), company: new Set() };
  walk(node, ID_TO_REF, (kind, v) => out[kind].add(v));
  return out;
}

export function collectRefs(node: unknown): Record<RefKind, Set<string>> {
  const out: Record<RefKind, Set<string>> = { group: new Set(), user: new Set(), company: new Set() };
  walk(node, REF_TO_ID, (kind, v) => out[kind].add(v));
  return out;
}

export function idsToRefs(node: unknown, lookup: (kind: RefKind, id: string) => string | undefined): unknown {
  return rewrite(node, Object.fromEntries(Object.entries(ID_TO_REF).map(([k, v]) => [k, { to: v.ref, kind: v.kind }])), lookup);
}

export function refsToIds(node: unknown, lookup: (kind: RefKind, ref: string) => string | undefined): unknown {
  return rewrite(node, Object.fromEntries(Object.entries(REF_TO_ID).map(([k, v]) => [k, { to: v.id, kind: v.kind }])), lookup);
}
