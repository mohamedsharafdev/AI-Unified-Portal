-- Up Migration
-- Stronger search (Masar, phase 5):
--   * part of a request number anywhere ("0012" finds HR-LV-2026-00123), through a
--     trigram index on the number;
--   * form answers and the requester's name are searchable (weights C and B);
--   * close matches when nothing matches exactly (a typo in a title), through a
--     trigram index on the Arabic-normalised, lower-case title.
-- app.search_task_ids keeps its signature and visibility rules; p_number now
-- means "number contains" and a new p_fuzzy overload adds close matches.

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.task_search ADD COLUMN title text;
CREATE INDEX task_search_number_trgm_idx ON app.task_search USING gin (number gin_trgm_ops) WHERE number IS NOT NULL;
CREATE INDEX task_search_title_trgm_idx ON app.task_search USING gin (title gin_trgm_ops);

-- Form answers as one line of text: top-level values only, file ids and booleans left out.
CREATE OR REPLACE FUNCTION app.form_answers_text(p jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT left(coalesce(string_agg(e.value, ' '), ''), 20000)
    FROM jsonb_each_text(coalesce(p, '{}'::jsonb)) e
   WHERE e.value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND e.value NOT IN ('true', 'false') AND length(e.value) BETWEEN 1 AND 2000;
$$;

CREATE OR REPLACE FUNCTION app.task_search_document(p_number text, p_short text, p_description text, p_requester text, p_answers text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, app AS $$
  SELECT app.task_search_document(p_number, p_short, p_description)
      || setweight(to_tsvector('simple', app.normalize_arabic(coalesce(p_requester, ''))), 'B')
      || setweight(to_tsvector('english', coalesce(p_answers, '')), 'C')
      || setweight(to_tsvector('simple', app.normalize_arabic(coalesce(p_answers, ''))), 'C');
$$;

CREATE OR REPLACE FUNCTION app.task_search_refresh(p_tenant uuid, p_task uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  INSERT INTO app.task_search (tenant_id, task_id, number, document, title, company_id, opened_by, assigned_to,
                               assignment_group_id, created_at, deleted_at, updated_at)
  SELECT t.tenant_id, t.id, t.number,
         app.task_search_document(t.number, t.short_description, tt.description, u.display_name, app.form_answers_text(wc.form_data)),
         lower(app.normalize_arabic(t.short_description)),
         t.company_id, t.opened_by, t.assigned_to, t.assignment_group_id, t.created_at, t.deleted_at, now()
    FROM app.task t
    LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
    LEFT JOIN app.workflow_case wc ON wc.tenant_id = t.tenant_id AND wc.id = t.id
    LEFT JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.opened_by
   WHERE t.tenant_id = p_tenant AND t.id = p_task
  ON CONFLICT (tenant_id, task_id) DO UPDATE
     SET number = EXCLUDED.number, document = EXCLUDED.document, title = EXCLUDED.title, company_id = EXCLUDED.company_id,
         opened_by = EXCLUDED.opened_by, assigned_to = EXCLUDED.assigned_to,
         assignment_group_id = EXCLUDED.assignment_group_id, created_at = EXCLUDED.created_at,
         deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at;
$$;
GRANT EXECUTE ON FUNCTION app.form_answers_text(jsonb), app.task_search_document(text, text, text, text, text) TO app_rw, app_worker;

-- Form answers change on the case row: keep the search row in step.
CREATE OR REPLACE FUNCTION app.tg_case_search() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.form_data IS DISTINCT FROM OLD.form_data THEN
    PERFORM app.task_search_refresh(NEW.tenant_id, NEW.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER workflow_case_search_sync AFTER INSERT OR UPDATE OF form_data ON app.workflow_case
  FOR EACH ROW EXECUTE FUNCTION app.tg_case_search();

-- Backfill (batched for large tables in production: see runbook).
SELECT app.task_search_refresh(t.tenant_id, t.id) FROM app.task t;

-- p_number: the number contains the text (3+ digits, letters and dashes allowed).
-- p_fuzzy: close matches on the title (word similarity), for when nothing matched exactly.
CREATE OR REPLACE FUNCTION app.search_task_ids(p_query text, p_number boolean, p_after_at timestamptz, p_after_id uuid, p_limit integer, p_fuzzy boolean)
RETURNS TABLE (task_id uuid, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_tenant    uuid    := app.ctx_tenant();
  v_user      uuid    := app.ctx_user();
  v_companies uuid[]  := app.ctx_companies();
  v_groups    uuid[]  := app.ctx_groups();
  v_tsq       tsquery;
  v_match     text;
  v_branch    text;
  v_q         text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR p_query IS NULL OR length(p_query) NOT BETWEEN 2 AND 200 THEN
    RETURN;
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'search limit must be between 1 and 101' USING ERRCODE = '22023';
  END IF;
  IF p_number THEN
    IF p_query !~ '^[A-Za-z0-9-]{3,30}$' OR regexp_count(p_query, '[0-9]') < 3 THEN RETURN; END IF;
    v_q := upper(p_query);
    -- '%%' because v_branch goes through format() a second time below.
    v_match := 's.number LIKE ''%%'' || $1 || ''%%''';
  ELSIF p_fuzzy THEN
    v_q := lower(app.normalize_arabic(p_query));
    IF length(v_q) < 3 THEN RETURN; END IF;
    -- A little looser than the default 0.6, for this transaction only (one typo in a short word).
    PERFORM set_config('pg_trgm.word_similarity_threshold', '0.5', true);
    v_match := '$1 OPERATOR(public.<%%) s.title';
  ELSE
    v_q := p_query;
    v_tsq := websearch_to_tsquery('english', p_query) || websearch_to_tsquery('simple', app.normalize_arabic(p_query));
    IF numnode(v_tsq) = 0 THEN RETURN; END IF;
    v_match := 's.document @@ $2';
  END IF;
  v_branch := format(
    'SELECT s.task_id, s.created_at FROM app.task_search s %%s
      WHERE s.tenant_id = $3 AND s.deleted_at IS NULL AND s.company_id = ANY ($5) AND %s
        AND ($7::timestamptz IS NULL OR (s.created_at, s.task_id) < ($7, $8)) %%s
      ORDER BY s.created_at DESC, s.task_id DESC LIMIT $9', v_match);

  IF app.ctx_has_role('task.read_all') AND (p_number OR p_fuzzy) THEN
    -- Take the matches from the trigram index first, then sort (see 0107 for why).
    RETURN QUERY EXECUTE format(
      'WITH m AS MATERIALIZED (
         SELECT s.task_id, s.created_at FROM app.task_search s
          WHERE s.tenant_id = $3 AND %s AND s.deleted_at IS NULL AND s.company_id = ANY ($5)
            AND ($7::timestamptz IS NULL OR (s.created_at, s.task_id) < ($7, $8)))
       SELECT m.task_id, m.created_at FROM m ORDER BY m.created_at DESC, m.task_id DESC LIMIT $9', replace(v_match, '%%', '%'))
      USING v_q, v_tsq, v_tenant, v_user, v_companies, v_groups, p_after_at, p_after_id, p_limit;
  ELSIF app.ctx_has_role('task.read_all') THEN
    RETURN QUERY EXECUTE format(v_branch, '', '')
      USING v_q, v_tsq, v_tenant, v_user, v_companies, v_groups, p_after_at, p_after_id, p_limit;
  ELSE
    RETURN QUERY EXECUTE format(
      'SELECT u.task_id, u.created_at FROM (
         (%s) UNION (%s) UNION (%s) UNION (%s)) u
       ORDER BY u.created_at DESC, u.task_id DESC LIMIT $9',
      format(v_branch, '', 'AND s.opened_by = $4'),
      format(v_branch, '', 'AND s.assigned_to = $4'),
      format(v_branch, '', 'AND s.assignment_group_id = ANY ($6)'),
      format(v_branch, 'JOIN app.approver_task_ids() a(id) ON a.id = s.task_id', ''))
      USING v_q, v_tsq, v_tenant, v_user, v_companies, v_groups, p_after_at, p_after_id, p_limit;
  END IF;
END
$$;
REVOKE EXECUTE ON FUNCTION app.search_task_ids(text, boolean, timestamptz, uuid, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_task_ids(text, boolean, timestamptz, uuid, integer, boolean) TO app_rw, app_ro;

-- The five-argument form keeps working (exact matches).
CREATE OR REPLACE FUNCTION app.search_task_ids(p_query text, p_number boolean, p_after_at timestamptz, p_after_id uuid, p_limit integer)
RETURNS TABLE (task_id uuid, created_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT * FROM app.search_task_ids(p_query, p_number, p_after_at, p_after_id, p_limit, false);
$$;

-- Down Migration
DROP TRIGGER IF EXISTS workflow_case_search_sync ON app.workflow_case;
DROP FUNCTION IF EXISTS app.tg_case_search();
DROP FUNCTION IF EXISTS app.search_task_ids(text, boolean, timestamptz, uuid, integer, boolean);
CREATE OR REPLACE FUNCTION app.task_search_refresh(p_tenant uuid, p_task uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  INSERT INTO app.task_search (tenant_id, task_id, number, document, company_id, opened_by, assigned_to,
                               assignment_group_id, created_at, deleted_at, updated_at)
  SELECT t.tenant_id, t.id, t.number, app.task_search_document(t.number, t.short_description, tt.description),
         t.company_id, t.opened_by, t.assigned_to, t.assignment_group_id, t.created_at, t.deleted_at, now()
    FROM app.task t LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
   WHERE t.tenant_id = p_tenant AND t.id = p_task
  ON CONFLICT (tenant_id, task_id) DO UPDATE
     SET number = EXCLUDED.number, document = EXCLUDED.document, company_id = EXCLUDED.company_id,
         opened_by = EXCLUDED.opened_by, assigned_to = EXCLUDED.assigned_to,
         assignment_group_id = EXCLUDED.assignment_group_id, created_at = EXCLUDED.created_at,
         deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at;
$$;
DROP FUNCTION IF EXISTS app.task_search_document(text, text, text, text, text);
DROP FUNCTION IF EXISTS app.form_answers_text(jsonb);
DROP INDEX IF EXISTS app.task_search_title_trgm_idx;
DROP INDEX IF EXISTS app.task_search_number_trgm_idx;
ALTER TABLE app.task_search DROP COLUMN IF EXISTS title;
SELECT app.task_search_refresh(t.tenant_id, t.id) FROM app.task t;
-- Restore the 0107 five-argument function (number by prefix).
CREATE OR REPLACE FUNCTION app.search_task_ids(p_query text, p_number boolean, p_after_at timestamptz, p_after_id uuid, p_limit integer)
RETURNS TABLE (task_id uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_tenant    uuid    := app.ctx_tenant();
  v_user      uuid    := app.ctx_user();
  v_companies uuid[]  := app.ctx_companies();
  v_groups    uuid[]  := app.ctx_groups();
  v_tsq       tsquery;
  v_match     text;
  v_branch    text;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR p_query IS NULL OR length(p_query) NOT BETWEEN 2 AND 200 THEN
    RETURN;
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'search limit must be between 1 and 101' USING ERRCODE = '22023';
  END IF;
  IF p_number THEN
    IF p_query !~ '^[A-Za-z]{2,5}[0-9]{3,12}$' THEN RETURN; END IF;
    v_match := 's.number LIKE upper($1) || ''%%''';
  ELSE
    v_tsq := websearch_to_tsquery('english', p_query) || websearch_to_tsquery('simple', app.normalize_arabic(p_query));
    IF numnode(v_tsq) = 0 THEN RETURN; END IF;
    v_match := 's.document @@ $2';
  END IF;
  v_branch := format(
    'SELECT s.task_id, s.created_at FROM app.task_search s %%s
      WHERE s.tenant_id = $3 AND s.deleted_at IS NULL AND s.company_id = ANY ($5) AND %s
        AND ($7::timestamptz IS NULL OR (s.created_at, s.task_id) < ($7, $8)) %%s
      ORDER BY s.created_at DESC, s.task_id DESC LIMIT $9', v_match);
  IF app.ctx_has_role('task.read_all') AND p_number THEN
    RETURN QUERY EXECUTE
      'WITH m AS MATERIALIZED (
         SELECT s.task_id, s.created_at FROM app.task_search s
          WHERE s.tenant_id = $3 AND s.number LIKE upper($1) || ''%'' AND s.deleted_at IS NULL AND s.company_id = ANY ($5)
            AND ($7::timestamptz IS NULL OR (s.created_at, s.task_id) < ($7, $8)))
       SELECT m.task_id, m.created_at FROM m ORDER BY m.created_at DESC, m.task_id DESC LIMIT $9'
      USING p_query, v_tsq, v_tenant, v_user, v_companies, v_groups, p_after_at, p_after_id, p_limit;
  ELSIF app.ctx_has_role('task.read_all') THEN
    RETURN QUERY EXECUTE format(v_branch, '', '')
      USING p_query, v_tsq, v_tenant, v_user, v_companies, v_groups, p_after_at, p_after_id, p_limit;
  ELSE
    RETURN QUERY EXECUTE format(
      'SELECT u.task_id, u.created_at FROM (
         (%s) UNION (%s) UNION (%s) UNION (%s)) u
       ORDER BY u.created_at DESC, u.task_id DESC LIMIT $9',
      format(v_branch, '', 'AND s.opened_by = $4'),
      format(v_branch, '', 'AND s.assigned_to = $4'),
      format(v_branch, '', 'AND s.assignment_group_id = ANY ($6)'),
      format(v_branch, 'JOIN app.approver_task_ids() a(id) ON a.id = s.task_id', ''))
      USING p_query, v_tsq, v_tenant, v_user, v_companies, v_groups, p_after_at, p_after_id, p_limit;
  END IF;
END
$$;
