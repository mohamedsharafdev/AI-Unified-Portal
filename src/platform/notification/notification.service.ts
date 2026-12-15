import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../shared/config/config';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { invalid } from '../shared/errors/domain-error';
import type { DomainEvent } from '../shared/events/domain-event';
import { compileCached } from '../shared/expression/expression';
import { escapeHtml, render } from './template';

const recipientSpec = z.union([
  z.enum(['requester', 'assignee', 'approvers']),
  z.string().regex(/^(group|user):[0-9a-f-]{36}$/),
]);

export const templateInputSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_.-]{1,99}$/),
  eventType: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\.v[1-9][0-9]*$/),
  sysClassName: z.string().nullable().optional(),
  channel: z.enum(['email', 'sms', 'teams']),
  recipients: z.array(recipientSpec).min(1),
  bodies: z
    .array(z.object({ locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), subject: z.string().max(300).nullable().optional(), body: z.string().min(1).max(100_000) }))
    .min(1)
    .refine((b) => b.some((x) => x.locale === 'en'), 'an English body is required as fallback'),
});
export type TemplateInput = z.infer<typeof templateInputSchema>;

/** Studio review events; their emails use built-in wording (no template). */
export const STUDIO_REVIEW_EVENTS = ['studio.change_submitted.v1', 'studio.change_reviewed.v1'] as const;

/** Event types the engine listens to; templates select among them. */
export const NOTIFIABLE_EVENTS = [
  'task.created.v1',
  'task.state_changed.v1',
  'task.assigned.v1',
  'approval.started.v1',
  'approval.step_opened.v1',
  'approval.reassigned.v1',
  'approval.escalated.v1',
  'approval.returned.v1',
  'approval.completed.v1',
  'sla.warning.v1',
  'sla.breached.v1',
  'sla.reminder.v1',
] as const;

interface TemplateRow {
  id: string;
  channel: 'email' | 'sms' | 'teams';
  recipients: string[];
  condition: string | null;
}

/** What a template condition can test: the event's fields plus the request's state and priority. */
export function conditionContext(payload: Record<string, unknown>, task: { state: string; priority: number; sys_class_name: string }): Record<string, unknown> {
  return { ...payload, state: task.state, priority: task.priority, class: task.sys_class_name };
}

/**
 * Notification engine. On each event it finds matching templates (by event
 * type, optionally by class), resolves recipients, renders per recipient
 * locale and queues messages in the same transaction (unique per event,
 * template and recipient, so a redelivered event never sends twice).
 */
@Injectable()
export class NotificationService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async createTemplate(input: unknown): Promise<string> {
    const parsed = templateInputSchema.safeParse(input);
    if (!parsed.success) throw invalid('template_invalid', 'Notification template is not valid', parsed.error.issues);
    const t = parsed.data;
    if (!(NOTIFIABLE_EVENTS as readonly string[]).includes(t.eventType)) {
      throw invalid('template_event_unknown', `Event ${t.eventType} does not trigger notifications`);
    }
    const tx = currentTx();
    const { tenantId } = currentDbContext();
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO app.notification_template (tenant_id, code, event_type, sys_class_name, channel, recipients)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [tenantId, t.code, t.eventType, t.sysClassName ?? null, t.channel, JSON.stringify(t.recipients)],
    );
    const id = rows[0]!.id;
    for (const b of t.bodies) {
      await tx.query(
        `INSERT INTO app.notification_template_body (tenant_id, template_id, locale, subject, body) VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, id, b.locale, b.subject ?? null, b.body],
      );
    }
    return id;
  }

  /** Called by the consumer inside the worker transaction. Returns the number of messages queued. */
  /**
   * Studio review emails: "X sent a change for your review" to the app's publishers, and
   * "X published your change" / "X sent your change back" to its author. The recipients were
   * worked out by the Studio when the event was written.
   */
  async planStudioEvent(event: DomainEvent): Promise<number> {
    const tx = currentTx();
    const p = event.payload as { change_id: string; title: string; outcome?: 'published' | 'rejected'; comment?: string; author_id?: string; reviewer_id?: string; recipients?: string[] };
    if (!p.recipients?.length) return 0;
    const actorId = event.type === 'studio.change_submitted.v1' ? p.author_id : p.reviewer_id;
    const people = await tx.query<{ id: string; email: string; display_name: string; locale: string }>(
      `SELECT id, email, display_name, locale FROM app.app_user WHERE tenant_id = $1 AND id = ANY ($2::uuid[])`,
      [event.tenantId, [...p.recipients, actorId].filter(Boolean)],
    );
    const actor = people.rows.find((u) => u.id === actorId)?.display_name ?? '';
    const ref = `CR-${p.change_id.slice(-6).toUpperCase()}`;
    const link = `${this.config.PORTAL_BASE_URL}/studio/changes/${p.change_id}`;
    let queued = 0;
    for (const u of people.rows.filter((x) => p.recipients!.includes(x.id) && x.email)) {
      const ar = u.locale.startsWith('ar');
      const line =
        event.type === 'studio.change_submitted.v1'
          ? ar ? `${actor} أرسل تعديلًا لمراجعتك قبل النشر` : `${actor} sent a change for your review`
          : p.outcome === 'published'
            ? ar ? `${actor} نشر تعديلك` : `${actor} published your change`
            : ar ? `${actor} أعاد إليك التعديل بملاحظة` : `${actor} sent your change back with a note`;
      const note = p.outcome === 'rejected' && p.comment ? `<p style="border-inline-start:3px solid #c9a227;padding-inline-start:10px">${escapeHtml(p.comment)}</p>` : '';
      const body =
        `<div dir="${ar ? 'rtl' : 'ltr'}"><p>${escapeHtml(line)}: <strong>${escapeHtml(p.title)}</strong> (${ref})</p>${note}` +
        `<p><a href="${escapeHtml(link)}">${ar ? 'افتح التعديل' : 'Open the change'}</a></p></div>`;
      const r = await tx.query(
        `INSERT INTO app.notification_message (tenant_id, event_id, studio_change_id, recipient_id, channel, address, locale, subject, body)
         VALUES ($1, $2, $3, $4, 'email', $5, $6, $7, $8)
         ON CONFLICT (tenant_id, event_id, recipient_id) WHERE template_id IS NULL DO NOTHING`,
        [event.tenantId, event.id, p.change_id, u.id, u.email, u.locale, `${line} · ${p.title} (${ref})`, body],
      );
      queued += r.rowCount ?? 0;
    }
    return queued;
  }

  async planForEvent(event: DomainEvent): Promise<number> {
    const tx = currentTx();
    const tenantId = event.tenantId;
    const p = event.payload;
    const taskId = (p.task_id as string | undefined) ?? (event.aggregateType === 'task' ? event.aggregateId : undefined);
    if (!taskId) return 0;
    const task = (
      await tx.query<{ id: string; number: string | null; short_description: string; state: string; sys_class_name: string; opened_by: string; assigned_to: string | null; priority: number }>(
        `SELECT id, number, short_description, state, sys_class_name, opened_by, assigned_to, priority FROM app.task WHERE tenant_id = $1 AND id = $2`,
        [tenantId, taskId],
      )
    ).rows[0];
    if (!task) return 0;
    // An item known by an official reference (a memo) is named by it, not by its task number.
    const reference = (await tx.query<{ ref: string | null }>(`SELECT app.task_reference($1, $2) AS ref`, [tenantId, taskId])).rows[0]?.ref;
    if (reference) task.number = reference;
    const cfg = await tx.query<{ notifications_enabled: boolean }>(
      `SELECT notifications_enabled FROM app.class_config WHERE tenant_id = $1 AND sys_class_name = $2`,
      [tenantId, task.sys_class_name],
    );
    if (cfg.rows[0] && !cfg.rows[0].notifications_enabled) return 0;

    const templates = await tx.query<TemplateRow>(
      `SELECT id, channel, recipients, condition FROM app.notification_template
        WHERE tenant_id = $1 AND event_type = $2 AND active AND (sys_class_name IS NULL OR sys_class_name = $3)`,
      [tenantId, event.type, task.sys_class_name],
    );
    let queued = 0;
    for (const tpl of templates.rows) {
      // A condition that fails to evaluate (bad data) sends nothing rather than the wrong message.
      if (tpl.condition) {
        let pass: boolean;
        try {
          pass = compileCached(tpl.condition).test(conditionContext(p, task));
        } catch {
          pass = false;
        }
        if (!pass) continue;
      }
      const recipients = await this.resolveRecipients(tx, tenantId, tpl.recipients, task, p);
      if (recipients.length === 0) continue;
      const bodies = await tx.query<{ locale: string; subject: string | null; body: string }>(
        `SELECT locale, subject, body FROM app.notification_template_body WHERE tenant_id = $1 AND template_id = $2`,
        [tenantId, tpl.id],
      );
      const byLocale = new Map(bodies.rows.map((b) => [b.locale, b]));
      const users = await tx.query<{ id: string; email: string; display_name: string; locale: string; external_id: string }>(
        `SELECT id, email, display_name, locale, external_id FROM app.app_user
          WHERE tenant_id = $1 AND id = ANY ($2::uuid[]) AND active AND NOT is_system`,
        [tenantId, recipients],
      );
      for (const user of users.rows) {
        const body = byLocale.get(user.locale) ?? byLocale.get(user.locale.slice(0, 2)) ?? byLocale.get('en');
        if (!body) continue;
        const address = tpl.channel === 'email' ? user.email : user.external_id;
        const vars = {
          task: { ...task, link: `${this.config.PORTAL_BASE_URL}/requests/${task.id}` },
          event: { type: event.type, ...p },
          recipient: { display_name: user.display_name },
        };
        const mode = tpl.channel === 'email' ? 'html' : 'text';
        const r = await tx.query(
          `INSERT INTO app.notification_message (tenant_id, event_id, template_id, task_id, recipient_id, channel, address, locale, subject, body)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (tenant_id, event_id, template_id, recipient_id) DO NOTHING`,
          [
            tenantId,
            event.id,
            tpl.id,
            task.id,
            user.id,
            tpl.channel,
            address,
            user.locale,
            body.subject ? render(body.subject, vars, 'text') : null,
            render(body.body, vars, mode),
          ],
        );
        queued += r.rowCount ?? 0;
      }
    }
    return queued;
  }

  private async resolveRecipients(
    tx: PoolClient,
    tenantId: string,
    specs: string[],
    task: { id: string; opened_by: string; assigned_to: string | null },
    payload: Record<string, unknown>,
  ): Promise<string[]> {
    const out = new Set<string>();
    for (const s of specs) {
      if (s === 'requester') out.add(task.opened_by);
      else if (s === 'assignee' && task.assigned_to) out.add(task.assigned_to);
      else if (s === 'approvers' && Array.isArray(payload.approvers)) payload.approvers.forEach((a) => typeof a === 'string' && out.add(a));
      else if (s === 'approvers' && typeof payload.stage_ref === 'string') {
        // Deadline events name the step: whoever still has to decide it.
        const { rows } = await tx.query<{ user_id: string }>(
          `SELECT user_id FROM app.approval_pending_approvers($1, $2) AS user_id`,
          [tenantId, payload.stage_ref],
        );
        rows.forEach((r) => out.add(r.user_id));
      }
      else if (s === 'watchers') {
        // People who follow the item without acting on it (a memo's CC and copies).
        const { rows } = await tx.query<{ user_id: string }>(`SELECT app.task_watchers($1, $2) AS user_id`, [tenantId, task.id]);
        rows.forEach((r) => out.add(r.user_id));
      } else if (s.startsWith('user:')) out.add(s.slice(5));
      else if (s.startsWith('group:')) {
        const { rows } = await tx.query<{ user_id: string }>(
          `SELECT user_id FROM app.app_group_member WHERE tenant_id = $1 AND group_id = $2`,
          [tenantId, s.slice(6)],
        );
        rows.forEach((r) => out.add(r.user_id));
      }
    }
    return [...out];
  }
}
