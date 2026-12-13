-- Up Migration
-- Approval scenarios: a named approval workflow can be shared, so that every app (module)
-- and every service can link to it. A shared scenario belongs to no app (app_code NULL);
-- only a tenant-wide Studio admin changes it, through a change request as before.

SET LOCAL lock_timeout = '5s';

ALTER TABLE app.approval_definition ADD COLUMN shared boolean NOT NULL DEFAULT false;
ALTER TABLE app.approval_definition ADD CONSTRAINT approval_definition_shared_ck CHECK (NOT shared OR app_code IS NULL);

-- Down Migration
ALTER TABLE app.approval_definition DROP CONSTRAINT IF EXISTS approval_definition_shared_ck;
ALTER TABLE app.approval_definition DROP COLUMN IF EXISTS shared;
