-- Up Migration
-- Memo search (CTS, plan 4.9): a memo is found by what people know it by.
--   * its official reference (SAL/2026/0012), whole or in part, on the memo and on every copy
--     delivered from it, through a new reference column with a trigram index;
--   * its tags, the sending department, the departments, people and parties it went to, the
--     sender's reference of an incoming letter and its own fields (weight B, both languages).
-- The search row is refreshed whenever any of these change.

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.task_search ADD COLUMN reference text;
CREATE INDEX task_search_reference_trgm_idx ON app.task_search USING gin (reference gin_trgm_ops) WHERE reference IS NOT NULL;

-- The words a memo is known by, for the memo itself or a copy delivered from it; NULL for other items.
CREATE FUNCTION app.cts_search_text(p_tenant uuid, p_task uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH c AS (
    SELECT c.* FROM app.cts_correspondence c
     WHERE c.tenant_id = p_tenant
       AND c.id = coalesce((SELECT d.correspondence_id FROM app.cts_delivery d WHERE d.tenant_id = p_tenant AND d.id = p_task), p_task))
  SELECT left(concat_ws(' ',
           c.reference_no, replace(c.reference_no, '/', ' '), c.external_ref,
           array_to_string(c.tags, ' '),
           fu.name, fu.name_ar, fu.code, fp.name, fp.name_ar,
           app.form_answers_text(c.form_data),
           (SELECT string_agg(concat_ws(' ', ou.name, ou.name_ar, ou.code, au.display_name, p.name, p.name_ar), ' ')
              FROM app.cts_recipient r
              LEFT JOIN app.org_unit ou ON ou.tenant_id = r.tenant_id AND ou.id = r.unit_id
              LEFT JOIN app.app_user au ON au.tenant_id = r.tenant_id AND au.id = r.user_id
              LEFT JOIN app.cts_party p ON p.tenant_id = r.tenant_id AND p.id = r.party_id
             WHERE r.tenant_id = c.tenant_id AND r.correspondence_id = c.id)), 20000)
    FROM c
    LEFT JOIN app.org_unit fu ON fu.tenant_id = c.tenant_id AND fu.id = c.from_unit_id
    LEFT JOIN app.cts_party fp ON fp.tenant_id = c.tenant_id AND fp.id = c.from_party_id
$$;
REVOKE ALL ON FUNCTION app.cts_search_text(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_search_text(uuid, uuid) TO app_rw, app_worker;

CREATE OR REPLACE FUNCTION app.task_search_refresh(p_tenant uuid, p_task uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  INSERT INTO app.task_search (tenant_id, task_id, number, reference, document, title, company_id, opened_by, assigned_to,
                               assignment_group_id, created_at, deleted_at, updated_at)
  SELECT t.tenant_id, t.id, t.number, upper(x.reference),
         app.task_search_document(t.number, t.short_description, tt.description, u.display_name, app.form_answers_text(wc.form_data))
           || setweight(to_tsvector('simple', app.normalize_arabic(coalesce(x.memo, ''))), 'B')
           || setweight(to_tsvector('english', coalesce(x.memo, '')), 'B'),
         lower(app.normalize_arabic(t.short_description)),
         t.company_id, t.opened_by, t.assigned_to, t.assignment_group_id, t.created_at, t.deleted_at, now()
    FROM app.task t
    LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
    LEFT JOIN app.workflow_case wc ON wc.tenant_id = t.tenant_id AND wc.id = t.id
    LEFT JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.opened_by
    CROSS JOIN LATERAL (
      SELECT CASE WHEN t.sys_class_name IN ('cts_correspondence', 'cts_delivery') THEN app.task_reference(t.tenant_id, t.id) END AS reference,
             CASE WHEN t.sys_class_name IN ('cts_correspondence', 'cts_delivery') THEN app.cts_search_text(t.tenant_id, t.id) END AS memo
    ) x
   WHERE t.tenant_id = p_tenant AND t.id = p_task
  ON CONFLICT (tenant_id, task_id) DO UPDATE
     SET number = EXCLUDED.number, reference = EXCLUDED.reference, document = EXCLUDED.document, title = EXCLUDED.title,
         company_id = EXCLUDED.company_id, opened_by = EXCLUDED.opened_by, assigned_to = EXCLUDED.assigned_to,
         assignment_group_id = EXCLUDED.assignment_group_id, created_at = EXCLUDED.created_at,
         deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at;
$$;

-- A memo and every copy delivered from it.
CREATE FUNCTION app.cts_search_refresh(p_tenant uuid, p_correspondence uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT app.task_search_refresh(p_tenant, x.id)
    FROM (SELECT p_correspondence AS id
          UNION ALL
          SELECT d.id FROM app.cts_delivery d WHERE d.tenant_id = p_tenant AND d.correspondence_id = p_correspondence) x;
$$;
REVOKE ALL ON FUNCTION app.cts_search_refresh(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cts_search_refresh(uuid, uuid) TO app_rw, app_worker;

CREATE FUNCTION app.tg_cts_correspondence_search() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.reference_no IS DISTINCT FROM OLD.reference_no OR NEW.tags IS DISTINCT FROM OLD.tags
     OR NEW.form_data IS DISTINCT FROM OLD.form_data OR NEW.from_unit_id IS DISTINCT FROM OLD.from_unit_id
     OR NEW.from_party_id IS DISTINCT FROM OLD.from_party_id OR NEW.external_ref IS DISTINCT FROM OLD.external_ref THEN
    PERFORM app.cts_search_refresh(NEW.tenant_id, NEW.id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER cts_correspondence_search_sync
  AFTER UPDATE OF reference_no, tags, form_data, from_unit_id, from_party_id, external_ref ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_cts_correspondence_search();
-- The row is written after its task: index the memo once its own row exists.
CREATE FUNCTION app.tg_cts_correspondence_search_ins() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  PERFORM app.task_search_refresh(NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER cts_correspondence_search_ins AFTER INSERT ON app.cts_correspondence
  FOR EACH ROW EXECUTE FUNCTION app.tg_cts_correspondence_search_ins();

CREATE FUNCTION app.tg_cts_recipient_search() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.cts_search_refresh(OLD.tenant_id, OLD.correspondence_id);
  ELSE
    PERFORM app.cts_search_refresh(NEW.tenant_id, NEW.correspondence_id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER cts_recipient_search_sync AFTER INSERT OR UPDATE OF unit_id, user_id, party_id OR DELETE ON app.cts_recipient
  FOR EACH ROW EXECUTE FUNCTION app.tg_cts_recipient_search();

-- A delivered copy is a task of its own: index it once it is linked to its memo.
CREATE FUNCTION app.tg_cts_delivery_search() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  PERFORM app.task_search_refresh(NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER cts_delivery_search_sync AFTER INSERT ON app.cts_delivery
  FOR EACH ROW EXECUTE FUNCTION app.tg_cts_delivery_search();

-- Backfill: memos and their copies only (other items do not change).
SELECT app.task_search_refresh(t.tenant_id, t.id) FROM app.task t WHERE t.sys_class_name IN ('cts_correspondence', 'cts_delivery');

-- p_number: the request number or the memo's official reference contains the text (3+ digits;
-- letters, dashes and slashes allowed, so SAL/2026/0012 and 2026/0012 both work).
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
    IF p_query !~ '^[A-Za-z0-9/-]{3,30}$' OR regexp_count(p_query, '[0-9]') < 3 THEN RETURN; END IF;
    v_q := upper(p_query);
    -- '%%' because v_branch goes through format() a second time below.
    v_match := '(s.number LIKE ''%%'' || $1 || ''%%'' OR s.reference LIKE ''%%'' || $1 || ''%%'')';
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

-- Down Migration
DROP TRIGGER IF EXISTS cts_delivery_search_sync ON app.cts_delivery;
DROP TRIGGER IF EXISTS cts_recipient_search_sync ON app.cts_recipient;
DROP TRIGGER IF EXISTS cts_correspondence_search_ins ON app.cts_correspondence;
DROP TRIGGER IF EXISTS cts_correspondence_search_sync ON app.cts_correspondence;
DROP FUNCTION IF EXISTS app.tg_cts_delivery_search();
DROP FUNCTION IF EXISTS app.tg_cts_recipient_search();
DROP FUNCTION IF EXISTS app.tg_cts_correspondence_search_ins();
DROP FUNCTION IF EXISTS app.tg_cts_correspondence_search();
DROP FUNCTION IF EXISTS app.cts_search_refresh(uuid, uuid);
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
DROP FUNCTION IF EXISTS app.cts_search_text(uuid, uuid);
DROP INDEX IF EXISTS app.task_search_reference_trgm_idx;
ALTER TABLE app.task_search DROP COLUMN IF EXISTS reference;
SELECT app.task_search_refresh(t.tenant_id, t.id) FROM app.task t WHERE t.sys_class_name IN ('cts_correspondence', 'cts_delivery');
