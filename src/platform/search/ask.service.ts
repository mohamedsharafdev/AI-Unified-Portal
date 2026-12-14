import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AiService } from '../ai/public-api';
import { currentTx } from '../shared/database/request-context';
import { invalid } from '../shared/errors/domain-error';
import { type TaskRow, type TaskView, toView } from '../task/public-api';

/** What the AI understood from a question, shown back to the user as chips. */
export interface AskFilters {
  words: string | null;
  state: 'open' | 'closed' | 'draft' | null;
  requester: string | null;
  from: string | null;
  to: string | null;
}

export interface AskResult {
  filters: AskFilters;
  tasks: TaskView[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const check = z.object({
  words: z.string().max(200).nullable(),
  state: z.enum(['open', 'closed', 'draft']).nullable(),
  requester: z.string().max(120).nullable(),
  from: z.string().regex(DAY).nullable(),
  to: z.string().regex(DAY).nullable(),
});
const nullable = (t: Record<string, unknown>) => ({ anyOf: [t, { type: 'null' }] });
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['words', 'state', 'requester', 'from', 'to'],
  properties: {
    words: { ...nullable({ type: 'string' }), description: 'Words or a request number to look for (service, subject, number), or null' },
    state: { ...nullable({ type: 'string', enum: ['open', 'closed', 'draft'] }), description: 'open = still running, closed = finished (approved, rejected or cancelled), draft' },
    requester: { ...nullable({ type: 'string' }), description: 'Name of the person who made the request, or null' },
    from: { ...nullable({ type: 'string' }), description: 'Earliest creation day, YYYY-MM-DD, or null' },
    to: { ...nullable({ type: 'string' }), description: 'Latest creation day, YYYY-MM-DD, or null' },
  },
};

const SYSTEM =
  'You turn a question about requests in an employee services portal into search filters. ' +
  'Questions may be in English or Arabic (Gulf or Egyptian). Keep names and words in the language they were typed. ' +
  'Leave a filter null when the question does not say it. Never invent names or numbers. ' +
  'Relative dates ("last month", "الأسبوع الماضي") are worked out from the given date. Answer only with the JSON object.';

/**
 * "Ask AI" search: the model only turns the question into filters; the requests
 * themselves come from the database under the user's own visibility rules (task RLS),
 * so the AI never sees or returns anything the user could not open.
 */
@Injectable()
export class AskService {
  constructor(private readonly ai: AiService) {}

  async ask(question: string, today = new Date()): Promise<AskResult> {
    const q = (question ?? '').trim();
    if (q.length < 3) throw invalid('query_too_short', 'Type a question of at least 3 characters');
    if (q.length > 300) throw invalid('query_too_long', 'Questions are limited to 300 characters');
    const day = today.toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
    const filters = await this.ai.json({
      system: SYSTEM,
      prompt: `Today is ${day}.\nQuestion: ${q}`,
      schema,
      check,
      effort: 'low',
    });
    return { filters, tasks: await this.find(filters) };
  }

  /** The filtered requests the user may see, newest first (task RLS applies). */
  async find(f: AskFilters): Promise<TaskView[]> {
    const tx = currentTx();
    let ids: string[] | null = null;
    if (f.words?.trim()) {
      const w = f.words.trim();
      const looksLikeNumber = /^[A-Za-z0-9/-]{3,30}$/.test(w) && (w.match(/\d/g)?.length ?? 0) >= 3;
      const hits = await tx.query<{ task_id: string }>(`SELECT task_id FROM app.search_task_ids($1, $2, NULL, NULL, 101, false)`, [w, looksLikeNumber]);
      ids = hits.rows.map((h) => h.task_id);
      if (!ids.length) {
        const close = await tx.query<{ task_id: string }>(`SELECT task_id FROM app.search_task_ids($1, false, NULL, NULL, 101, true)`, [w]);
        ids = close.rows.map((h) => h.task_id);
      }
      if (!ids.length) return [];
    }
    const { rows } = await tx.query<TaskRow>(
      `SELECT t.id, t.number, t.sys_class_name, t.company_id, t.state, t.priority, t.short_description, t.opened_by,
              t.assigned_to, t.assignment_group_id, t.parent_id, t.created_at, t.updated_at, t.closed_at, t.version,
              t.created_at::text AS cursor_at
         FROM app.task t
         LEFT JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.opened_by
        WHERE t.tenant_id = (SELECT app.ctx_tenant()) AND t.deleted_at IS NULL AND t.parent_id IS NULL
          AND ($1::uuid[] IS NULL OR t.id = ANY ($1::uuid[]))
          AND ($2::text IS NULL
               OR ($2 = 'draft' AND t.state = 'draft')
               OR ($2 = 'open' AND t.state <> 'draft' AND t.closed_at IS NULL)
               OR ($2 = 'closed' AND t.closed_at IS NOT NULL))
          AND ($3::text IS NULL OR u.display_name ILIKE '%' || $3 || '%' OR word_similarity($3, u.display_name) > 0.5)
          AND ($4::date IS NULL OR t.created_at >= ($4::date)::timestamp AT TIME ZONE 'Asia/Dubai')
          AND ($5::date IS NULL OR t.created_at < ($5::date + 1)::timestamp AT TIME ZONE 'Asia/Dubai')
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT 50`,
      [ids, f.state, f.requester?.replace(/[\\%_]/g, (c) => `\\${c}`) ?? null, f.from, f.to],
    );
    return rows.map(toView);
  }
}
