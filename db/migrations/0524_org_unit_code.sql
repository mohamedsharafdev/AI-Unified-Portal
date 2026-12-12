-- Up Migration
-- Two codes for each department, set in Studio > Departments:
--   code        the department code as the organisation knows it (1020, FIN-01...), for reference
--   short_code  a short abbreviation (IT, HR, FIN) used to build official reference numbers such as
--               IT/2026/0001 (CTS memos first; Case services may opt in later). A department without
--               one borrows the nearest parent's (app.org_unit_code_of).

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.org_unit
  ADD COLUMN code text,
  ADD COLUMN short_code text,
  ADD CONSTRAINT org_unit_code_ck CHECK (code IS NULL OR code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$'),
  ADD CONSTRAINT org_unit_short_code_ck CHECK (short_code IS NULL OR short_code ~ '^[A-Z][A-Z0-9]{1,9}$');
CREATE UNIQUE INDEX org_unit_code_uk ON app.org_unit (tenant_id, code) WHERE code IS NOT NULL;
CREATE UNIQUE INDEX org_unit_short_code_uk ON app.org_unit (tenant_id, short_code) WHERE short_code IS NOT NULL;

-- The short code of a department, or of its nearest parent that has one; NULL when none has.
CREATE OR REPLACE FUNCTION app.org_unit_code_of(p_tenant uuid, p_unit uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  WITH RECURSIVE up AS (
    SELECT o.id, o.parent_id, o.short_code AS code, 0 AS depth FROM app.org_unit o
     WHERE o.tenant_id = p_tenant AND o.id = p_unit AND p_tenant = app.ctx_tenant()
    UNION ALL
    SELECT p.id, p.parent_id, p.short_code, up.depth + 1 FROM app.org_unit p JOIN up ON p.tenant_id = p_tenant AND p.id = up.parent_id
     WHERE up.code IS NULL AND up.depth < 50
  )
  SELECT code FROM up WHERE code IS NOT NULL ORDER BY depth LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app.org_unit_code_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_unit_code_of(uuid, uuid) TO app_rw, app_worker, app_ro;

-- Down Migration
DROP FUNCTION IF EXISTS app.org_unit_code_of(uuid, uuid);
DROP INDEX IF EXISTS app.org_unit_short_code_uk;
DROP INDEX IF EXISTS app.org_unit_code_uk;
ALTER TABLE app.org_unit DROP CONSTRAINT IF EXISTS org_unit_short_code_ck, DROP CONSTRAINT IF EXISTS org_unit_code_ck,
  DROP COLUMN IF EXISTS short_code, DROP COLUMN IF EXISTS code;
