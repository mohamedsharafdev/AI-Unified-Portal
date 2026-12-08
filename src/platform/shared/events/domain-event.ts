/** Envelope of every event leaving the outbox. Payloads are versioned by event_type (*.vN). */
export interface DomainEvent<P extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  seq: string;
  tenantId: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: P;
  headers: { actor_id?: string; request_id?: string };
  occurredAt: string;
}

export interface OutboxRow {
  id: string;
  seq: string;
  tenant_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
  headers: { actor_id?: string; request_id?: string };
  occurred_at: Date;
  attempts: number;
}

export function toDomainEvent(row: OutboxRow): DomainEvent {
  return {
    id: row.id,
    seq: String(row.seq),
    tenantId: row.tenant_id,
    type: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    payload: row.payload,
    headers: row.headers ?? {},
    occurredAt: row.occurred_at.toISOString(),
  };
}

export const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\.v[1-9][0-9]*$/;
