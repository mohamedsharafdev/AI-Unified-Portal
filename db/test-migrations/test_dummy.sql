-- Test-only task class. Applied by the test harness after the real
-- migrations, never in deployed environments. It proves that the platform and
-- the Phase 1 engines work for any class registered through the standard pattern.
INSERT INTO app.app_registry (code, name, description) VALUES ('test', 'Test application', 'Test-only task classes')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS app.test_dummy (
  tenant_id       uuid        NOT NULL,
  id              uuid        NOT NULL,
  sys_class_name  text        NOT NULL DEFAULT 'test_dummy',
  dummy_payload   jsonb       NOT NULL DEFAULT '{}'::jsonb,
  version         integer     NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT test_dummy_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT test_dummy_class_ck CHECK (sys_class_name = 'test_dummy'),
  CONSTRAINT test_dummy_task_fk FOREIGN KEY (tenant_id, id, sys_class_name)
    REFERENCES app.task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.class_registry WHERE sys_class_name = 'test_dummy') THEN
    PERFORM app.register_extension_table('app.test_dummy'::regclass);
    INSERT INTO app.class_registry (sys_class_name, app_code, label, number_prefix, extension_table)
    VALUES ('test_dummy', 'test', 'Test dummy', 'TST', 'app.test_dummy'::regclass);
  END IF;
END
$$;

-- A second test class, used to prove class-consistency rejections.
CREATE TABLE IF NOT EXISTS app.test_other (
  tenant_id       uuid        NOT NULL,
  id              uuid        NOT NULL,
  sys_class_name  text        NOT NULL DEFAULT 'test_other',
  CONSTRAINT test_other_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT test_other_class_ck CHECK (sys_class_name = 'test_other'),
  CONSTRAINT test_other_task_fk FOREIGN KEY (tenant_id, id, sys_class_name)
    REFERENCES app.task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.class_registry WHERE sys_class_name = 'test_other') THEN
    PERFORM app.register_extension_table('app.test_other'::regclass);
    INSERT INTO app.class_registry (sys_class_name, app_code, label, number_prefix, extension_table)
    VALUES ('test_other', 'test', 'Test other', 'TSO', 'app.test_other'::regclass);
  END IF;
END
$$;
