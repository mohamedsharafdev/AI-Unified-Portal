/**
 * One signature per person on the memo: someone who approved twice (again after a return, or at
 * two stages) appears once, with their latest signature, in the order of the signatures.
 */
export function oneSignatureEach<T extends { actor_id: string; decided_at: string | Date }>(rows: T[]): T[] {
  const latest = new Map<string, T>();
  for (const r of rows) {
    const had = latest.get(r.actor_id);
    if (!had || new Date(r.decided_at) >= new Date(had.decided_at)) latest.set(r.actor_id, r);
  }
  return [...latest.values()].sort((a, b) => new Date(a.decided_at).getTime() - new Date(b.decided_at).getTime());
}
