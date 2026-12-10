-- Up Migration
-- The schemas of the given form versions, oldest first, for module reports that list the
-- form's answers as columns. Owned by the catalog, so modules read form versions through
-- this function instead of the catalog's tables. Runs with the caller's rights (RLS applies).
CREATE OR REPLACE FUNCTION app.form_version_schemas(p_ids uuid[])
RETURNS TABLE (id uuid, version_no integer, schema jsonb)
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT fv.id, fv.version_no, fv.schema
    FROM app.form_version fv
   WHERE fv.tenant_id = app.ctx_tenant() AND fv.id = ANY (p_ids)
   ORDER BY fv.version_no;
$$;
GRANT EXECUTE ON FUNCTION app.form_version_schemas(uuid[]) TO app_rw, app_worker, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.form_version_schemas(uuid[]);
