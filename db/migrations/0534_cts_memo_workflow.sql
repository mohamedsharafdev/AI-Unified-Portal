-- Up Migration
-- The approval workflow the author chose for this memo from the Studio's published flows. NULL: the
-- memo service's own flow. Read when the memo is sent (the task type tells the platform which
-- definition to start).
ALTER TABLE app.cts_correspondence ADD COLUMN workflow_version_id uuid;
ALTER TABLE app.cts_correspondence
  ADD CONSTRAINT cts_correspondence_workflow_fk FOREIGN KEY (tenant_id, workflow_version_id)
  REFERENCES app.approval_definition_version (tenant_id, id) ON DELETE RESTRICT;

-- Down Migration
ALTER TABLE app.cts_correspondence DROP CONSTRAINT IF EXISTS cts_correspondence_workflow_fk;
ALTER TABLE app.cts_correspondence DROP COLUMN IF EXISTS workflow_version_id;
