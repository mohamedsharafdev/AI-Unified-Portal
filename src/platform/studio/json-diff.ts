/** One difference between two JSON documents, by path (e.g. "fields.2.label.en"). */
export interface JsonChange {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

/**
 * Structural diff for the Studio review screen. Arrays of objects with a `key`
 * (form fields, workflow stages, fulfilment items) are matched by key, so a
 * moved or inserted field reads as one change, not a cascade.
 */
export function jsonDiff(before: unknown, after: unknown, path = '', out: JsonChange[] = [], limit = 500): JsonChange[] {
  if (out.length >= limit) return out;
  if (JSON.stringify(before) === JSON.stringify(after)) return out;
  if (before === undefined) {
    out.push({ path, kind: 'added', after });
    return out;
  }
  if (after === undefined) {
    out.push({ path, kind: 'removed', before });
    return out;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const keyed = (a: unknown[]) => a.every((x) => isObj(x) && typeof x.key === 'string');
    if (keyed(before) && keyed(after)) {
      const b = new Map(before.map((x) => [(x as { key: string }).key, x]));
      const a = new Map(after.map((x) => [(x as { key: string }).key, x]));
      for (const [k, v] of a) jsonDiff(b.get(k), v, join(path, k), out, limit);
      for (const [k, v] of b) if (!a.has(k)) out.push({ path: join(path, k), kind: 'removed', before: v });
      const order = (m: Map<string, unknown>, other: Map<string, unknown>) => [...m.keys()].filter((k) => other.has(k)).join(',');
      if (order(b, a) !== order(a, b)) out.push({ path: join(path, '(order)'), kind: 'changed', before: [...b.keys()], after: [...a.keys()] });
      return out;
    }
    const n = Math.max(before.length, after.length);
    for (let i = 0; i < n; i++) jsonDiff(before[i], after[i], join(path, String(i)), out, limit);
    return out;
  }
  if (isObj(before) && isObj(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) jsonDiff(before[k], after[k], join(path, k), out, limit);
    return out;
  }
  out.push({ path, kind: 'changed', before, after });
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const join = (a: string, b: string) => (a ? `${a}.${b}` : b);
