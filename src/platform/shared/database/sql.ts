import type { PoolClient } from 'pg';

/** Writes a versioned domain event in the caller's transaction (transactional outbox). */
export async function emitEvent(
  tx: PoolClient,
  type: string,
  aggregateType: string,
  aggregateId: string,
  tenantId: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>('SELECT app.emit_event($1, $2, $3, $4, $5) AS id', [
    type,
    aggregateType,
    aggregateId,
    tenantId,
    JSON.stringify(payload),
  ]);
  return rows[0]!.id;
}

export function isPgError(err: unknown, code: string, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e.code === code && (constraint === undefined || e.constraint === constraint);
}
