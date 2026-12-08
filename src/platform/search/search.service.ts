import { Injectable } from '@nestjs/common';
import { type CatalogItem, CatalogService } from '../catalog/public-api';
import { currentTx } from '../shared/database/request-context';
import { invalid } from '../shared/errors/domain-error';
import { decodeCursor, encodeCursor, type Page, type TaskRow, type TaskView, toView } from '../task/public-api';

export interface SearchResult {
  services: CatalogItem[];
  tasks: Page<TaskView>;
}

/** A request number typed whole or in part: prefix letters and at least 3 digits (e.g. "REQ000", "REQ00012"). */
const NUMBER_LIKE = /^[A-Za-z]{2,5}\d{3,12}$/;
const MAX_QUERY = 200;

/**
 * Global search over services and requests. Requests come from task_search
 * (one tsvector per task, English stemming plus Arabic-normalised 'simple'
 * terms) through the search_task_ids function, which returns only requests the user
 * may open; the page is then read from task under RLS, so a request the user
 * cannot open is never returned even if the two ever disagreed. Newest first
 * with keyset paging: relevance ordering cannot be paged stably, and users
 * mostly look for recent requests.
 */
@Injectable()
export class SearchService {
  constructor(private readonly catalog: CatalogService) {}

  async search(rawQuery: string, locale: string, limit = 20, after?: string): Promise<SearchResult> {
    const q = (rawQuery ?? '').trim();
    if (q.length < 2) throw invalid('query_too_short', 'Type at least 2 characters');
    if (q.length > MAX_QUERY) throw invalid('query_too_long', `Search text is limited to ${MAX_QUERY} characters`);
    const n = Math.min(Math.max(Math.trunc(limit) || 20, 1), 50);
    const cur = decodeCursor(after);
    // Services only on the first page: they are few and ranked by similarity.
    const services = cur ? [] : await this.catalog.searchVisible(q, locale, 5);
    const byNumber = NUMBER_LIKE.test(q) && /\d/.test(q);
    const tx = currentTx();
    // Phase 1: one page of visible matches (search_task_ids applies the task
    // visibility rules itself so the search indexes stay usable; see 0107_search.sql).
    const hits = await tx.query<{ task_id: string; cursor_at: string }>(
      `SELECT h.task_id, h.created_at::text AS cursor_at FROM app.search_task_ids($1, $2, $3, $4, $5) h`,
      [q, byNumber, cur?.at ?? null, cur?.id ?? null, n + 1],
    );
    // Phase 2: the task rows for that page (task RLS applies again).
    const ids = hits.rows.map((h) => h.task_id);
    const { rows } = ids.length
      ? await tx.query<TaskRow>(
          `SELECT t.id, t.number, t.sys_class_name, t.company_id, t.state, t.priority, t.short_description, t.opened_by,
                  t.assigned_to, t.assignment_group_id, t.parent_id, t.created_at, t.updated_at, t.closed_at, t.version,
                  t.created_at::text AS cursor_at
             FROM app.task t
            WHERE t.tenant_id = (SELECT app.ctx_tenant()) AND t.id = ANY ($1::uuid[])
            ORDER BY t.created_at DESC, t.id DESC`,
          [ids],
        )
      : { rows: [] as TaskRow[] };
    const more = hits.rows.length > n;
    const pageIds = new Set(ids.slice(0, n));
    const last = more ? hits.rows[n - 1] : undefined;
    return {
      services,
      tasks: { items: rows.filter((r) => pageIds.has(r.id)).map(toView), nextCursor: last ? encodeCursor(last.cursor_at, last.task_id) : null },
    };
  }
}
