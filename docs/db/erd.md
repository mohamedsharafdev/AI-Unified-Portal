# Data model

Every tenant-owned table is keyed by `(tenant_id, id)` and every foreign key carries `tenant_id`, so a row can never reference another tenant's row.

```mermaid
erDiagram
  tenant ||--o{ company : has
  tenant ||--o{ app_user : has
  tenant ||--o{ app_group : has
  tenant ||--o{ tenant_idp : "trusts"
  app_user ||--o{ app_user_company : "scoped to"
  company ||--o{ app_user_company : ""
  app_group ||--o{ app_group_member : ""
  app_user ||--o{ app_group_member : ""
  app_user ||--o{ app_role_grant : ""
  app_group ||--o{ app_role_grant : ""

  class_registry ||--o{ task : "types"
  task_state ||--o{ task : ""
  task_priority ||--o{ task : ""
  company ||--o{ task : owns
  app_user ||--o{ task : "opened_by / assigned_to"
  app_group ||--o{ task : "assignment_group"
  task ||--o{ task : "parent_id (depth <= 10, no cycles)"
  task ||--|| task_text : "1:1 (on demand)"
  task ||--|| EXTENSION : "exactly one, same class"
  tenant ||--o{ number_sequence : ""

  tenant ||--o{ outbox_event : ""
  tenant ||--o{ processed_event : ""
  app_user ||--o{ idempotency_key : ""

  task {
    uuid tenant_id PK
    uuid id PK "UUID v7"
    text number "UNIQUE per tenant; NULL only in draft"
    text sys_class_name FK
    uuid company_id FK
    uuid opened_by FK
    uuid assigned_to FK "nullable"
    uuid assignment_group_id FK "nullable"
    text state FK
    smallint priority FK
    text short_description
    uuid parent_id FK "nullable"
    uuid cmdb_ci_id "nullable; FK in Phase 6"
    int version
    timestamptz created_at
    timestamptz updated_at
    timestamptz closed_at
    timestamptz deleted_at
    uuid deleted_by
    bool legal_hold
  }
  EXTENSION {
    uuid tenant_id PK
    uuid id PK
    text sys_class_name "CHECK = '<class>'"
  }
  class_registry {
    text sys_class_name PK
    text app_code
    text number_prefix UK
    regclass extension_table UK
  }
  sys_audit {
    timestamptz occurred_at PK "partition key, monthly"
    uuid id PK
    uuid tenant_id
    uuid actor_id
    text action "insert/update/delete/read"
    text table_name
    jsonb row_pk
    jsonb old_data
    jsonb new_data
  }
  outbox_event {
    uuid id PK
    bigint seq "write order"
    uuid tenant_id
    text event_type "name.vN"
    jsonb payload
    timestamptz available_at "lease"
    timestamptz published_at
  }
```

`EXTENSION` stands for any type table (`incident`, `workflow_case`, `cts_correspondence`, ... and the test-only `test_dummy`). Each is created with the shape checked by `app.register_extension_table()`:

- PK `(tenant_id, id)`
- `sys_class_name` with `CHECK (sys_class_name = '<class>')`
- FK `(tenant_id, id, sys_class_name) → task (tenant_id, id, sys_class_name) ON DELETE CASCADE ON UPDATE RESTRICT`

`sys_audit` has no foreign keys on purpose: audit rows must survive the rows they describe.

## Phase 1: shared engines

All tables below are tenant-owned (`tenant_id` in the key and in every FK) and under RLS. Definitions (`*_version`) are frozen once published.

```mermaid
erDiagram
  form_definition ||--o{ form_version : "versions"
  service ||--o{ service_version : "versions"
  service ||--o{ service_audience : "visible to"
  form_version ||--o{ service_version : "form of"
  approval_definition ||--o{ approval_definition_version : "versions"
  approval_definition_version ||--o{ service_version : "flow of"
  class_registry ||--o{ service : "creates tasks of"
  class_registry ||--o{ class_config : "per tenant"

  task ||--o| approval_instance : "approval"
  approval_definition_version ||--o{ approval_instance : "snapshot of"
  approval_instance ||--o{ approval_step : "stages"
  approval_step ||--o{ approval_step_approver : "who may decide"
  approval_step ||--o{ approval_decision : "append-only"
  app_user ||--o{ delegation : "delegates"

  business_calendar ||--o{ calendar_holiday : ""
  business_calendar ||--o{ sla_definition : ""
  sla_definition ||--o{ sla_matrix_rule : "class / priority / company"
  task ||--o{ task_sla : "task and stage timers"
  task_sla ||--o{ task_sla_pause : ""

  notification_template ||--o{ notification_template_body : "per locale"
  notification_template ||--o{ notification_message : "planned"
  task ||--o{ notification_message : ""

  task ||--o{ attachment : ""
  task ||--|| task_search : "search document + visibility keys"
```

- `service_version` points at a frozen `form_version` and (optionally) a frozen `approval_definition_version`; a request records which `service_version` it came from in its type's extension row.
- `approval_instance.approval_snapshot` holds the stages that apply and the approvers resolved at submit, so later changes to groups or definitions do not change a running approval.
- `task_sla.scope` is `task` (one per task) or `stage` (one per approval step, `stage_ref` = step id).
- `task_search` is derived data, maintained by triggers on `task` and `task_text`.
