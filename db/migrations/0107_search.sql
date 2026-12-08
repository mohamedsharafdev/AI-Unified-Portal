-- Up Migration
-- Global search. task_search holds one row per task: a tsvector (English
-- stemming plus a 'simple' configuration over Arabic-normalised text, since
-- PostgreSQL has no Arabic stemmer), the number for prefix matches, and copies
-- of the task's visibility keys. Maintained by triggers on task and task_text,
-- so it can never drift from its source.
--
-- Why the visibility keys are copied and search runs in a function: under RLS,
-- PostgreSQL only uses an index condition before the policies when its
-- operator is LEAKPROOF, and neither full-text @@ nor LIKE is. A normal user's
-- search therefore scanned every row of the tenant (19 s on 1M tasks). Marking
-- them LEAKPROOF needs superuser, which managed PostgreSQL does not grant.
-- app.search_task_ids() is SECURITY DEFINER, applies exactly the task
-- visibility rules (a test compares it with RLS for several users) and picks
-- an index-driven plan. Direct reads of task_search stay protected by RLS.

SET LOCAL lock_timeout = '5s';

-- Arabic normalisation: strip diacritics and tatweel, unify alef / yaa / taa marbuta forms.
CREATE OR REPLACE FUNCTION app.normalize_arabic(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT SET search_path = pg_catalog AS $$
  SELECT translate(
           regexp_replace(p, '[ً-ٰٟـ]', '', 'g'),
           'أإآٱىة', 'اااايه');
$$;
GRANT EXECUTE ON FUNCTION app.normalize_arabic(text) TO app_rw, app_worker, app_ro;

CREATE TABLE app.task_search (
  tenant_id            uuid        NOT NULL,
  task_id              uuid        NOT NULL,
  -- NULL while the task is a draft (no number yet).
  number               text,
  document             tsvector    NOT NULL,
  -- Visibility keys, copied from task by the sync trigger.
  company_id           uuid        NOT NULL,
  opened_by            uuid        NOT NULL,
  -- NULL while unassigned / without a group, as on task.
  assigned_to          uuid,
  assignment_group_id  uuid,
  created_at           timestamptz NOT NULL,
  -- NULL unless the task is soft-deleted, as on task.
  deleted_at           timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_search_pkey PRIMARY KEY (tenant_id, task_id),
  CONSTRAINT task_search_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_search_document_idx ON app.task_search USING gin (document);
-- Number search is by prefix: a btree range (text_pattern_ops works under any collation).
-- A trigram index was 50x slower here because every number shares the same trigrams.
CREATE INDEX task_search_number_prefix_idx ON app.task_search (tenant_id, number text_pattern_ops) WHERE number IS NOT NULL;
-- Newest-first access paths: whole tenant (task.read_all), and per participant role.
CREATE INDEX task_search_recent_idx ON app.task_search (tenant_id, created_at DESC, task_id DESC) WHERE deleted_at IS NULL;
CREATE INDEX task_search_opened_by_idx ON app.task_search (tenant_id, opened_by, created_at DESC, task_id DESC) WHERE deleted_at IS NULL;
CREATE INDEX task_search_assigned_idx ON app.task_search (tenant_id, assigned_to, created_at DESC, task_id DESC)
  WHERE deleted_at IS NULL AND assigned_to IS NOT NULL;
CREATE INDEX task_search_group_idx ON app.task_search (tenant_id, assignment_group_id, created_at DESC, task_id DESC)
  WHERE deleted_at IS NULL AND assignment_group_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.task_search_document(p_number text, p_short text, p_description text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, app AS $$
  SELECT setweight(to_tsvector('simple', coalesce(p_number, '')), 'A')
      || setweight(to_tsvector('english', coalesce(p_short, '')), 'A')
      || setweight(to_tsvector('simple', app.normalize_arabic(coalesce(p_short, ''))), 'A')
      || setweight(to_tsvector('english', left(coalesce(p_description, ''), 200000)), 'B')
      || setweight(to_tsvector('simple', app.normalize_arabic(left(coalesce(p_description, ''), 200000))), 'B');
$$;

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

CREATE OR REPLACE FUNCTION app.tg_task_search() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_TABLE_NAME = 'task' THEN
    IF TG_OP = 'INSERT'
       OR NEW.number IS DISTINCT FROM OLD.number
       OR NEW.short_description IS DISTINCT FROM OLD.short_description
       OR NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
       OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
       OR NEW.assignment_group_id IS DISTINCT FROM OLD.assignment_group_id
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
      PERFORM app.task_search_refresh(NEW.tenant_id, NEW.id);
    END IF;
  ELSE
    IF TG_OP = 'INSERT' OR NEW.description IS DISTINCT FROM OLD.description THEN
      PERFORM app.task_search_refresh(NEW.tenant_id, NEW.task_id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
GRANT EXECUTE ON FUNCTION app.task_search_refresh(uuid, uuid), app.task_search_document(text, text, text) TO app_rw, app_worker;
CREATE TRIGGER task_search_sync
  AFTER INSERT OR UPDATE OF number, short_description, company_id, opened_by, assigned_to, assignment_group_id, deleted_at ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_search();
CREATE TRIGGER task_text_search_sync AFTER INSERT OR UPDATE OF description ON app.task_text
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_search();

-- Backfill existing tasks (batched for large tables in production: see runbook).
INSERT INTO app.task_search (tenant_id, task_id, number, document, company_id, opened_by, assigned_to, assignment_group_id, created_at, deleted_at)
SELECT t.tenant_id, t.id, t.number, app.task_search_document(t.number, t.short_description, tt.description),
       t.company_id, t.opened_by, t.assigned_to, t.assignment_group_id, t.created_at, t.deleted_at
  FROM app.task t LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
ON CONFLICT DO NOTHING;

-- Same rules as app.task (task_company_scope + participant / read_all / approver reads).
ALTER TABLE app.task_search ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_search_tenant_isolation ON app.task_search AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
CREATE POLICY task_search_company_scope ON app.task_search AS RESTRICTIVE FOR SELECT TO app_rw, app_ro
  USING (company_id = ANY ((SELECT app.ctx_companies())::uuid[]));
CREATE POLICY task_search_participant_read ON app.task_search FOR SELECT TO app_rw, app_ro
  USING (
    opened_by = (SELECT app.ctx_user())
    OR assigned_to = (SELECT app.ctx_user())
    OR assignment_group_id = ANY ((SELECT app.ctx_groups())::uuid[])
    OR (SELECT app.ctx_has_role('task.read_all'))
    OR task_id IN (SELECT app.approver_task_ids()));
CREATE POLICY task_search_worker ON app.task_search FOR SELECT TO app_worker USING (true);
GRANT SELECT ON app.task_search TO app_rw, app_ro, app_worker;

-- Search: page of (task_id, created_at) visible to the current user, newest
-- first, keyset after (p_after_at, p_after_id). p_number = true matches the
-- number by prefix, otherwise full text. Visibility mirrors the task policies.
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
    -- Prefix plus at least 3 digits keeps the match set bounded (see the read_all branch).
    IF p_query !~ '^[A-Za-z]{2,5}[0-9]{3,12}$' THEN RETURN; END IF;
    -- '%%' because v_branch goes through format() a second time below.
    v_match := 's.number LIKE upper($1) || ''%%''';
  ELSE
    v_tsq := websearch_to_tsquery('english', p_query) || websearch_to_tsquery('simple', app.normalize_arabic(p_query));
    IF numnode(v_tsq) = 0 THEN RETURN; END IF;
    v_match := 's.document @@ $2';
  END IF;
  -- Common conditions of every branch; $3..$9 are bound by USING below.
  v_branch := format(
    'SELECT s.task_id, s.created_at FROM app.task_search s %%s
      WHERE s.tenant_id = $3 AND s.deleted_at IS NULL AND s.company_id = ANY ($5) AND %s
        AND ($7::timestamptz IS NULL OR (s.created_at, s.task_id) < ($7, $8)) %%s
      ORDER BY s.created_at DESC, s.task_id DESC LIMIT $9', v_match);

  IF app.ctx_has_role('task.read_all') AND p_number THEN
    -- Prefix matches cluster in time, so a newest-first index walk filtered by
    -- the prefix can read most of the tenant before finding a page (650 ms on
    -- 1M tasks). Take the matches from the prefix index first, then sort.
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
    -- Union of the participant paths, each index-driven and limited, then merged.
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
REVOKE EXECUTE ON FUNCTION app.search_task_ids(text, boolean, timestamptz, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.search_task_ids(text, boolean, timestamptz, uuid, integer) TO app_rw, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.search_task_ids(text, boolean, timestamptz, uuid, integer);
DROP TRIGGER IF EXISTS task_text_search_sync ON app.task_text;
DROP TRIGGER IF EXISTS task_search_sync ON app.task;
DROP TABLE IF EXISTS app.task_search;
DROP FUNCTION IF EXISTS app.tg_task_search();
DROP FUNCTION IF EXISTS app.task_search_refresh(uuid, uuid);
DROP FUNCTION IF EXISTS app.task_search_document(text, text, text);
DROP FUNCTION IF EXISTS app.normalize_arabic(text);
