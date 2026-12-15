-- Up Migration
-- A version of the memo after each approval: the memo as it stood, with the approvals table
-- frozen as it was then (the first approver alone, then the first two...). Shown as a PDF.
ALTER TABLE app.cts_file_version DROP CONSTRAINT cts_file_version_source_ck;
ALTER TABLE app.cts_file_version ADD CONSTRAINT cts_file_version_source_ck CHECK (source IN ('template', 'word', 'upload', 'restore', 'approval'));
-- The approvals printed on that version: [{ userId, decidedAt }], in order. Only on 'approval' versions.
ALTER TABLE app.cts_file_version ADD COLUMN approvals jsonb;
ALTER TABLE app.cts_file_version ADD CONSTRAINT cts_file_version_approvals_ck
  CHECK ((source = 'approval') = (approvals IS NOT NULL) AND (approvals IS NULL OR jsonb_typeof(approvals) = 'array'));

-- Down Migration
DELETE FROM app.cts_file_version WHERE source = 'approval';
ALTER TABLE app.cts_file_version DROP CONSTRAINT cts_file_version_approvals_ck;
ALTER TABLE app.cts_file_version DROP COLUMN approvals;
ALTER TABLE app.cts_file_version DROP CONSTRAINT cts_file_version_source_ck;
ALTER TABLE app.cts_file_version ADD CONSTRAINT cts_file_version_source_ck CHECK (source IN ('template', 'word', 'upload', 'restore'));
