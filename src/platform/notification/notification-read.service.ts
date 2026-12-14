import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { forbidden, invalid } from '../shared/errors/domain-error';

export interface ReadState {
  /** Everything that happened before this is read ("mark all as read"); null before the first time. */
  seenAt: string | null;
  /** Notes opened one by one since, by the bell's key. */
  read: string[];
}

const KEEP_DAYS = 60;
const keysInput = z.object({ keys: z.array(z.string().trim().min(1).max(200)).min(1).max(200) }).strict();

/** The bell's read state per person (its own rows only, by RLS), so it follows them across devices. */
@Injectable()
export class NotificationReadService {
  private me() {
    const { tenantId, userId } = currentDbContext();
    if (!userId) throw forbidden('user_required', 'Sign in to see notifications');
    return { tenantId, userId };
  }

  async state(): Promise<ReadState> {
    const { tenantId, userId } = this.me();
    const tx = currentTx();
    const seen = await tx.query<{ seen_at: Date }>(`SELECT seen_at FROM app.notification_seen WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
    const read = await tx.query<{ note_key: string }>(
      `SELECT note_key FROM app.notification_read WHERE tenant_id = $1 AND user_id = $2 AND read_at > now() - make_interval(days => $3) ORDER BY read_at DESC LIMIT 1000`,
      [tenantId, userId, KEEP_DAYS],
    );
    return { seenAt: seen.rows[0]?.seen_at.toISOString() ?? null, read: read.rows.map((r) => r.note_key) };
  }

  async markRead(input: unknown): Promise<ReadState> {
    const p = keysInput.safeParse(input);
    if (!p.success) throw invalid('notification_keys_invalid', 'Up to 200 notification keys', p.error.issues);
    const { tenantId, userId } = this.me();
    const tx = currentTx();
    await tx.query(
      `INSERT INTO app.notification_read (tenant_id, user_id, note_key)
       SELECT $1, $2, k FROM unnest($3::text[]) AS k
       ON CONFLICT (tenant_id, user_id, note_key) DO NOTHING`,
      [tenantId, userId, [...new Set(p.data.keys)]],
    );
    await this.prune(tenantId, userId);
    return this.state();
  }

  async markAll(): Promise<ReadState> {
    const { tenantId, userId } = this.me();
    const tx = currentTx();
    await tx.query(
      `INSERT INTO app.notification_seen (tenant_id, user_id, seen_at) VALUES ($1, $2, now())
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET seen_at = excluded.seen_at`,
      [tenantId, userId],
    );
    // Single reads before the mark are covered by it now.
    await tx.query(`DELETE FROM app.notification_read WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
    return this.state();
  }

  private async prune(tenantId: string, userId: string) {
    await currentTx().query(`DELETE FROM app.notification_read WHERE tenant_id = $1 AND user_id = $2 AND read_at < now() - make_interval(days => $3)`, [
      tenantId,
      userId,
      KEEP_DAYS,
    ]);
  }
}
