import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { currentDbContext, currentTx } from '../shared/database/request-context';
import { isPgError } from '../shared/database/sql';
import { conflict, forbidden, invalid, notFound } from '../shared/errors/domain-error';
import { compile, ExpressionError } from '../shared/expression/expression';
import { NOTIFIABLE_EVENTS } from './notification.service';
import { render, variablesOf } from './template';

const recipient = z.union([z.enum(['requester', 'assignee', 'approvers', 'watchers']), z.string().regex(/^(group|user):[0-9a-f-]{36}$/)]);
const body = z.object({
  locale: z.enum(['en', 'ar']),
  subject: z.string().trim().max(300).nullable().optional(),
  body: z.string().trim().min(1).max(20_000),
});
const templateInput = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_.-]{1,99}$/, 'Use lower-case letters, digits, dots and dashes'),
    name: z.string().trim().min(1).max(200),
    nameAr: z.string().trim().max(200).nullable().optional(),
    description: z.string().trim().max(1000).default(''),
    eventType: z.enum(NOTIFIABLE_EVENTS),
    sysClassName: z.string().max(100).nullable().optional(),
    channel: z.enum(['email', 'teams']),
    recipients: z.array(recipient).min(1).max(20),
    condition: z.string().trim().max(2000).nullable().optional(),
    active: z.boolean().default(true),
    bodies: z.array(body).min(1).max(2),
  })
  .strict();

/** Variables every template may use; the event adds its own (see EVENT_FIELDS). */
export const TEMPLATE_VARIABLES = ['task.number', 'task.short_description', 'task.link', 'task.state', 'recipient.display_name'] as const;

/** Fields each event carries (template variables as event.<field>, and condition names). */
export const EVENT_FIELDS: Record<(typeof NOTIFIABLE_EVENTS)[number], string[]> = {
  'task.created.v1': ['state'],
  'task.state_changed.v1': ['from', 'to'],
  'task.assigned.v1': ['assigned_to'],
  'approval.started.v1': [],
  'approval.step_opened.v1': ['stage_key', 'stage_name', 'stage_name_ar', 'round'],
  'approval.reassigned.v1': ['stage_key'],
  'approval.escalated.v1': ['stage_key'],
  'approval.returned.v1': ['stage_key', 'stage_name', 'stage_name_ar'],
  'approval.completed.v1': ['outcome'],
  'sla.warning.v1': [],
  'sla.breached.v1': [],
  'sla.reminder.v1': ['reminder', 'of'],
};

export interface TemplateView {
  id: string;
  code: string;
  name: string;
  nameAr: string | null;
  description: string;
  eventType: string;
  sysClassName: string | null;
  channel: 'email' | 'teams' | 'sms';
  recipients: string[];
  condition: string | null;
  active: boolean;
  bodies: { locale: string; subject: string | null; body: string }[];
  updatedAt: string;
}

type DefaultSet = { module: string; templates: z.infer<typeof templateInput>[] };
const defaultSets = new Map<string, DefaultSet[]>();

/** The default templates each module ships with (definitions/<module>/notifications.json), read once. */
export function defaultTemplateSets(root = path.join(process.cwd(), 'definitions')): DefaultSet[] {
  let sets = defaultSets.get(root);
  if (!sets) {
    sets = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(path.join(root, d.name, 'notifications.json')))
      .map((d) => {
        const doc = JSON.parse(readFileSync(path.join(root, d.name, 'notifications.json'), 'utf8')) as { templates: unknown[] };
        return { module: d.name, templates: doc.templates.map((x) => templateInput.parse(x)) };
      });
    defaultSets.set(root, sets);
  }
  return sets;
}

const SAMPLE = {
  task: { number: 'CW-2026-000123', short_description: 'Business cards for the Jeddah office', link: 'https://portal.example/requests/…', state: 'in_progress' },
  recipient: { display_name: 'Noura Al Shehri' },
  event: { stage_name: 'Line manager', stage_name_ar: 'المدير المباشر', outcome: 'rejected', stage_key: 'manager', round: 1 },
};

/**
 * Notification templates in the Studio: list, edit (both languages), switch on and off, preview,
 * and the delivery log. Tenant-wide Studio admins and holders of platform.notification_admin.
 */
@Injectable()
export class NotificationAdminService {
  async list(): Promise<TemplateView[]> {
    await this.require();
    const { tenantId } = currentDbContext();
    const { rows } = await currentTx().query<TemplateRow>(
      `SELECT t.*, coalesce((SELECT jsonb_agg(jsonb_build_object('locale', b.locale, 'subject', b.subject, 'body', b.body) ORDER BY b.locale)
                              FROM app.notification_template_body b WHERE b.tenant_id = t.tenant_id AND b.template_id = t.id), '[]') AS bodies
         FROM app.notification_template t WHERE t.tenant_id = $1 ORDER BY t.sys_class_name NULLS FIRST, t.event_type, t.name`,
      [tenantId],
    );
    return rows.map(view);
  }

  async get(id: string): Promise<TemplateView> {
    const t = (await this.list()).find((x) => x.id === id);
    if (!t) throw notFound('Notification template');
    return t;
  }

  async create(input: unknown): Promise<TemplateView> {
    await this.require();
    const t = this.parse(input);
    const { tenantId } = currentDbContext();
    const tx = currentTx();
    try {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO app.notification_template (tenant_id, code, name, name_ar, description, event_type, sys_class_name, channel, recipients, condition, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [tenantId, t.code, t.name, t.nameAr || null, t.description, t.eventType, t.sysClassName ?? null, t.channel, JSON.stringify(t.recipients), t.condition || null, t.active],
      );
      await this.writeBodies(rows[0]!.id, t.bodies);
      return this.get(rows[0]!.id);
    } catch (e) {
      if (isPgError(e, '23505')) throw conflict('template_code_taken', 'A template with this code already exists');
      if (isPgError(e, '42501')) throw forbidden('notification_admin_required', 'Only Studio admins edit notification templates');
      throw e;
    }
  }

  /**
   * Adds each module's default templates (definitions/<module>/notifications.json) that the tenant
   * does not have yet, by code; templates already there, changed or switched off, are left alone.
   */
  async installDefaults(): Promise<{ added: string[] }> {
    await this.require();
    const { tenantId } = currentDbContext();
    const have = new Set(
      (await currentTx().query<{ code: string }>(`SELECT code FROM app.notification_template WHERE tenant_id = $1`, [tenantId])).rows.map((r) => r.code),
    );
    const added: string[] = [];
    for (const { templates } of defaultTemplateSets()) {
      for (const tpl of templates) {
        if (have.has(tpl.code)) continue;
        await this.create(tpl);
        added.push(tpl.code);
      }
    }
    return { added };
  }

  async update(id: string, input: unknown): Promise<TemplateView> {
    await this.require();
    const t = this.parse(input);
    const { tenantId } = currentDbContext();
    const r = await currentTx().query(
      `UPDATE app.notification_template SET code = $3, name = $4, name_ar = $5, description = $6, event_type = $7, sys_class_name = $8, channel = $9,
              recipients = $10, condition = $11, active = $12
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, t.code, t.name, t.nameAr || null, t.description, t.eventType, t.sysClassName ?? null, t.channel, JSON.stringify(t.recipients), t.condition || null, t.active],
    );
    if (!r.rowCount) throw notFound('Notification template');
    await currentTx().query(`DELETE FROM app.notification_template_body WHERE tenant_id = $1 AND template_id = $2`, [tenantId, id]);
    await this.writeBodies(id, t.bodies);
    return this.get(id);
  }

  async setActive(id: string, active: boolean): Promise<TemplateView> {
    await this.require();
    const r = await currentTx().query(`UPDATE app.notification_template SET active = $3 WHERE tenant_id = $1 AND id = $2`, [currentDbContext().tenantId, id, active]);
    if (!r.rowCount) throw notFound('Notification template');
    return this.get(id);
  }

  /** The template as a recipient would read it, with sample values. */
  preview(input: unknown): { locale: string; subject: string | null; body: string }[] {
    const b = z.object({ bodies: z.array(body).min(1).max(2), channel: z.enum(['email', 'teams']) }).safeParse(input);
    if (!b.success) throw invalid('template_invalid', 'Template is not valid', b.error.issues);
    return b.data.bodies.map((x) => ({
      locale: x.locale,
      subject: x.subject ? render(x.subject, SAMPLE, 'text') : null,
      body: render(x.body, SAMPLE, b.data.channel === 'email' ? 'html' : 'text'),
    }));
  }

  /** What the editor offers: events with their fields, variables and the module classes. */
  async catalog() {
    await this.require();
    const classes = await currentTx().query<{ sys_class_name: string; label: string; app_code: string }>(
      `SELECT sys_class_name, label, app_code FROM app.class_registry WHERE active ORDER BY label`,
    );
    return {
      events: NOTIFIABLE_EVENTS.map((e) => ({ type: e, fields: EVENT_FIELDS[e] })),
      variables: TEMPLATE_VARIABLES,
      classes: classes.rows.map((c) => ({ sysClassName: c.sys_class_name, label: c.label, appCode: c.app_code })),
    };
  }

  /** Recent messages and their delivery status (admin dashboard: integration errors). */
  async log(filter: { status?: string; limit?: number }) {
    await this.require();
    const { rows } = await currentTx().query(
      `SELECT m.id, m.channel, m.address, m.locale, m.subject, m.status, m.attempts, m.last_error, m.sent_at, m.created_at,
              u.display_name AS recipient_name, t.name AS template_name, k.number AS task_number
         FROM app.notification_message m
         JOIN app.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.recipient_id
         JOIN app.notification_template t ON t.tenant_id = m.tenant_id AND t.id = m.template_id
         LEFT JOIN app.task k ON k.tenant_id = m.tenant_id AND k.id = m.task_id
        WHERE m.tenant_id = $1 AND ($2::text IS NULL OR m.status = $2)
        ORDER BY m.created_at DESC LIMIT $3`,
      [currentDbContext().tenantId, filter.status ?? null, Math.min(Math.max(filter.limit ?? 50, 1), 200)],
    );
    return rows.map((r) => ({
      id: r.id,
      channel: r.channel,
      address: r.address,
      locale: r.locale,
      subject: r.subject,
      status: r.status,
      attempts: r.attempts,
      error: r.last_error,
      sentAt: r.sent_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
      recipientName: r.recipient_name,
      templateName: r.template_name,
      taskNumber: r.task_number,
    }));
  }

  private parse(input: unknown) {
    const r = templateInput.safeParse(input);
    if (!r.success) throw invalid('template_invalid', r.error.issues[0]?.message ?? 'Template is not valid', r.error.issues);
    const t = r.data;
    if (!t.bodies.some((b) => b.locale === 'en')) throw invalid('template_english_required', 'Write the English text: it is used when no other language fits');
    if (t.channel === 'email' && t.bodies.some((b) => !b.subject)) throw invalid('template_subject_required', 'Emails need a subject in each language');
    if (t.condition) {
      try {
        const known = new Set([...EVENT_FIELDS[t.eventType], 'state', 'priority', 'class']);
        const unknown = [...compile(t.condition).fields].filter((f) => !known.has(f));
        if (unknown.length) throw invalid('template_condition_field', `The condition uses ${unknown.join(', ')}, which this event does not have`);
      } catch (e) {
        if (e instanceof ExpressionError) throw invalid('template_condition_invalid', `Condition: ${e.message}`);
        throw e;
      }
    }
    const allowed = new Set<string>([...TEMPLATE_VARIABLES, ...EVENT_FIELDS[t.eventType].map((f) => `event.${f}`)]);
    for (const b of t.bodies) {
      const bad = [...variablesOf(b.body), ...variablesOf(b.subject ?? '')].filter((v) => !allowed.has(v));
      if (bad.length) throw invalid('template_variable_unknown', `{{${bad[0]}}} is not available for this event`);
    }
    return t;
  }

  private async writeBodies(id: string, bodies: z.infer<typeof body>[]): Promise<void> {
    const { tenantId } = currentDbContext();
    for (const b of bodies) {
      await currentTx().query(
        `INSERT INTO app.notification_template_body (tenant_id, template_id, locale, subject, body) VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, id, b.locale, b.subject || null, b.body],
      );
    }
  }

  private async require(): Promise<void> {
    const { rows } = await currentTx().query<{ ok: boolean }>(`SELECT app.ctx_has_role('platform.notification_admin') OR app.ctx_is_people_admin() AS ok`);
    if (!rows[0]?.ok) throw forbidden('notification_admin_required', 'Only Studio admins edit notification templates');
  }
}

interface TemplateRow {
  id: string;
  code: string;
  name: string;
  name_ar: string | null;
  description: string;
  event_type: string;
  sys_class_name: string | null;
  channel: 'email' | 'teams' | 'sms';
  recipients: string[];
  condition: string | null;
  active: boolean;
  bodies: { locale: string; subject: string | null; body: string }[];
  updated_at: Date;
}

function view(r: TemplateRow): TemplateView {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    nameAr: r.name_ar,
    description: r.description,
    eventType: r.event_type,
    sysClassName: r.sys_class_name,
    channel: r.channel,
    recipients: r.recipients,
    condition: r.condition,
    active: r.active,
    bodies: r.bodies,
    updatedAt: r.updated_at.toISOString(),
  };
}
