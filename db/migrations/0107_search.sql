-- Up Migration
-- Global search. task_search holds one tsvector per task (English stemming plus
-- a 'simple' configuration over Arabic-normalised text, since PostgreSQL has no
-- Arabic stemmer) and the number for trigram partial matches. Maintained by
-- triggers on task and task_text, so it can never drift from its source.

SET LOCAL lock_timeout = '5s';

-- Arabic normalisation: strip diacritics and tatweel, unify alef / yaa / taa marbuta forms.
CREATE OR REPLACE FUNCTION app.normalize_arabic(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT SET search_path = pg_catalog AS $$
  SELECT translate(
           regexp_replace(p, '[ً-ٰٟـ]', '', 'g'),
           'أإآٱىة', 'اااايه');
$$;
GRANT EXECUTE ON FUNCTION app.normalize_arabic(text) TO app_rw, app_worker, app_ro;

CREATE TABLE app.task_search (
  tenant_id   uuid        NOT NULL,
  task_id     uuid        NOT NULL,
  -- NULL while the task is a draft (no number yet).
  number      text,
  document    tsvector    NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_search_pkey PRIMARY KEY (tenant_id, task_id),
  CONSTRAINT task_search_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES app.task (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX task_search_document_idx ON app.task_search USING gin (document);
CREATE INDEX task_search_number_trgm_idx ON app.task_search USING gin (number gin_trgm_ops) WHERE number IS NOT NULL;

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
  INSERT INTO app.task_search (tenant_id, task_id, number, document, updated_at)
  SELECT t.tenant_id, t.id, t.number, app.task_search_document(t.number, t.short_description, tt.description), now()
    FROM app.task t LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
   WHERE t.tenant_id = p_tenant AND t.id = p_task
  ON CONFLICT (tenant_id, task_id) DO UPDATE
     SET number = EXCLUDED.number, document = EXCLUDED.document, updated_at = EXCLUDED.updated_at;
$$;

CREATE OR REPLACE FUNCTION app.tg_task_search() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_TABLE_NAME = 'task' THEN
    IF TG_OP = 'INSERT' OR NEW.number IS DISTINCT FROM OLD.number OR NEW.short_description IS DISTINCT FROM OLD.short_description THEN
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
CREATE TRIGGER task_search_sync AFTER INSERT OR UPDATE OF number, short_description ON app.task
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_search();
CREATE TRIGGER task_text_search_sync AFTER INSERT OR UPDATE OF description ON app.task_text
  FOR EACH ROW EXECUTE FUNCTION app.tg_task_search();

-- Backfill existing tasks (batched for large tables in production: see runbook).
INSERT INTO app.task_search (tenant_id, task_id, number, document)
SELECT t.tenant_id, t.id, t.number, app.task_search_document(t.number, t.short_description, tt.description)
  FROM app.task t LEFT JOIN app.task_text tt ON tt.tenant_id = t.tenant_id AND tt.task_id = t.id
ON CONFLICT DO NOTHING;

ALTER TABLE app.task_search ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_search_tenant_isolation ON app.task_search AS RESTRICTIVE FOR ALL TO app_rw, app_worker, app_ro
  USING (tenant_id = (SELECT app.ctx_tenant())) WITH CHECK (tenant_id = (SELECT app.ctx_tenant()));
-- Index rows are visible exactly when their task is visible.
CREATE POLICY task_search_follows_task ON app.task_search FOR SELECT TO app_rw, app_ro
  USING (EXISTS (SELECT 1 FROM app.task t WHERE t.tenant_id = task_search.tenant_id AND t.id = task_search.task_id));
CREATE POLICY task_search_worker ON app.task_search FOR SELECT TO app_worker USING (true);
GRANT SELECT ON app.task_search TO app_rw, app_ro, app_worker;

-- Down Migration
DROP TRIGGER IF EXISTS task_text_search_sync ON app.task_text;
DROP TRIGGER IF EXISTS task_search_sync ON app.task;
DROP FUNCTION IF EXISTS app.tg_task_search();
DROP FUNCTION IF EXISTS app.task_search_refresh(uuid, uuid);
DROP TABLE IF EXISTS app.task_search;
DROP FUNCTION IF EXISTS app.task_search_document(text, text, text);
DROP FUNCTION IF EXISTS app.normalize_arabic(text);
