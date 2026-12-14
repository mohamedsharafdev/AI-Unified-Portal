import { Injectable } from '@nestjs/common';
import { type CatalogItem, CatalogService } from '../catalog/public-api';
import { currentTx } from '../shared/database/request-context';
import { invalid } from '../shared/errors/domain-error';
import { decodeCursor, encodeCursor, type Page, type TaskRow, type TaskView, toView } from '../task/public-api';

export interface PersonHit {
  id: string;
  displayName: string;
}

export interface SearchResult {
  services: CatalogItem[];
  people: PersonHit[];
  tasks: Page<TaskView>;
  /** How the requests matched: exact words, part of a number, or close matches (nothing matched exactly). */
  match: 'text' | 'number' | 'close';
}

/** Part of a request number: letters, digits and dashes with at least 3 digits ("0012", "REQ00012", "HR-LV-2026-001"). */
const NUMBER_LIKE = /^[A-Za-z0-9/-]{3,30}$/;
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
    const people = cur ? [] : await this.people(q);
    const looksLikeNumber = NUMBER_LIKE.test(q) && (q.match(/\d/g)?.length ?? 0) >= 3;
    const tx = currentTx();
    // Phase 1: one page of visible matches (search_task_ids applies the task
    // visibility rules itself so the search indexes stay usable; see 0107 and 0516).
    const find = (byNumber: boolean, fuzzy: boolean) =>
      tx.query<{ task_id: string; cursor_at: string }>(
        `SELECT h.task_id, h.created_at::text AS cursor_at FROM app.search_task_ids($1, $2, $3, $4, $5, $6) h`,
        [q, byNumber, cur?.at ?? null, cur?.id ?? null, n + 1, fuzzy],
      );
    let match: SearchResult['match'] = looksLikeNumber ? 'number' : 'text';
    let hits = await find(looksLikeNumber, false);
    // A number-like text that is no number ("2026"): try the words too.
    if (!hits.rows.length && looksLikeNumber) {
      match = 'text';
      hits = await find(false, false);
    }
    // Nothing exact on the first page: close matches on the title (typos, a letter missing).
    if (!hits.rows.length && !cur && q.length >= 3) {
      match = 'close';
      hits = await find(false, true);
    }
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
      people,
      match,
      tasks: { items: rows.filter((r) => pageIds.has(r.id)).map(toView), nextCursor: last ? encodeCursor(last.cursor_at, last.task_id) : null },
    };
  }

  /** Colleagues whose name matches: shown so the user can look for their requests. Active people only. */
  private async people(q: string): Promise<PersonHit[]> {
    const { rows } = await currentTx().query<{ id: string; display_name: string }>(
      `SELECT u.id, u.display_name FROM app.app_user u
        WHERE u.tenant_id = (SELECT app.ctx_tenant()) AND u.active AND NOT u.is_system
          AND (u.display_name ILIKE '%' || $1 || '%' OR word_similarity($1, u.display_name) > 0.5)
        ORDER BY word_similarity($1, u.display_name) DESC, u.display_name
        LIMIT 4`,
      [q.replace(/[\\%_]/g, (c) => `\\${c}`)],
    );
    return rows.map((r) => ({ id: r.id, displayName: r.display_name }));
  }
}
