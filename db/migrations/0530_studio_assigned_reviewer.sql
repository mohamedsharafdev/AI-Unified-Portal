-- Up Migration
-- The author picks who reviews a change when sending it (a publisher of the app, never the
-- author). Only that person is told; the name shows on the change while it waits.
-- NULL: sent to every publisher of the app, as before.
ALTER TABLE app.studio_change_request
  ADD COLUMN assigned_reviewer uuid,
  ADD CONSTRAINT studio_change_request_assigned_reviewer_fk FOREIGN KEY (tenant_id, assigned_reviewer) REFERENCES app.app_user (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT studio_change_request_assigned_reviewer_ck CHECK (assigned_reviewer IS NULL OR assigned_reviewer <> created_by);

-- Down Migration
ALTER TABLE app.studio_change_request DROP COLUMN assigned_reviewer;
