# Shared contracts v1 and extension points

Declared at the Phase 5 freeze (9 December 2026). From here on, modules (Phase 6 onwards) build on these contracts without changing them.

## What v1 covers

The full list is machine-checked: `contracts/v1.json`, pinned by `test/contracts/contracts-v1.test.ts`.

| Contract | v1 surface | Rule |
| --- | --- | --- |
| HTTP API | 154 routes under `/api/v1` | Additive only: new routes, new optional request fields, new response fields. Never remove or rename a route or field, never make an optional field required, never change a field's type. A breaking change ships as `/api/v2/...` next to v1. |
| Events | 17 event types (`task.*`, `approval.*`, `sla.*`, `attachment.*`, `delegation.changed.v1`) in the envelope `DomainEvent` (id, seq, tenantId, type, aggregate, payload, headers, occurredAt) | Payload fields may be added, never removed or renamed. A breaking payload change is a new type (`*.v2`), published next to v1 until every consumer has moved. Consumers ignore fields they do not know. Delivery is at least once; consumers must be idempotent (`processed_event`). |
| Area public APIs | What each `src/**/public-api.ts` exports (16 areas) | Other areas import only these (dependency-cruiser). Removing an export is breaking. |
| Tables | `db/table-ownership.json` | An area reads and writes only its own tables and the common ones. Anything else goes through the owner's public API or an owner-provided SQL function (for example `app.task_is_late`, `app.service_label`, `app.department_head_of`). |
| Studio packages | `format: unified-portal/studio-package`, `formatVersion: 1` | Packages exported from v1 always import into later versions. |
| Tenant isolation | `tenant_id` on every row, RLS with a restrictive tenant policy, context only through `set_config(..., true)` | Not negotiable for new tables; `test/db/rls-catalogue.test.ts` fails on a table without it. |

Adding to a contract: make the change, run `UPDATE_CONTRACTS=1 npx vitest run test/contracts`, and review the diff of `contracts/v1.json` in the pull request. Removing anything makes the test fail on purpose.

## Extension points

A new module (for example Phase 7's) plugs into the platform through these, and needs no change to platform code.

### Server

| Extension point | Where | What a module provides |
| --- | --- | --- |
| Task types | `TaskTypeRegistry` (task) | A `TaskTypeHandler` for its class: save and load request data in its extension table, detail fields, optional submit checks. Called in the same transaction as the task row. |
| Service settings | `TypeSettingsRegistry` (catalog) | A `TypeSettingsValidator`: validate the class's `type_settings`, optionally check them against the service's form fields (`checkAgainstForm`) and describe what will happen on approval (`describeOutcome`, shown in the Studio test run). Without a validator a class accepts no settings. |
| Approval guards | `DecisionGuardRegistry` (approval) | A `DecisionGuard`: extra checks before an approver's decision is accepted (for example, fields that must be filled at a stage). |
| Form field types | `FieldTypeRegistry` (renderer) | `defineFieldType({ type, config, value })`: strict settings schema and value schema. The browser and the API validate with the same definition. |
| Customer 360 | `Customer360Aggregator` (task) | A `Customer360Provider` for a customer kind. Each provider runs in its own savepoint, so one failing module does not fail the view. |
| Reports | `ReportRegistry` (insights) | A `ReportProvider` per app: bilingual title, columns (count, hours, percent), and `run(tx, tenantId, since)` returning rows and totals. Runs tenant-wide, read-only, on the worker pool. The Studio shows it under Reports with no web change. |
| Notification channels | `CHANNEL_ADAPTERS` (notification) | A `ChannelAdapter` for a channel (email and Teams exist; SMS later). |
| Notifiable events | `NOTIFIABLE_EVENTS` (notification) | Templates can be attached to these 11 events, with conditions over the payload. |
| Event consumers | Subscription registry (shared events) | A named consumer per event type; it runs inside a worker transaction with deduplication. |
| Dashboard signals | `overdueTasks`, `notificationHealth`, `directoryHealth` | Owner-provided readers the dashboard calls; a module adds its own signal the same way (a function in its public API). |
| Word documents | `DocumentsService` (documents) | Nothing: any service of any app can get Word templates in the Studio, and a document is made when its request is approved. A module that needs the same data reads it through the public API: `signaturesOf(userId)` for a person's Arabic and English signatures, `stamps()` for department stamps, `forTask(taskId)` for the documents of a request. |
| Studio packages | `definitions/<module>/*.json` | Definitions in Git, imported through the Studio (validated and reviewed like any change). |

### Studio (web)

`web/src/studio/registry.ts`: a module calls `registerStudioModule({ appCode, typeSettings: { <class>: { titleKey, Editor } } })`. The service editor then shows the module's own settings editor for its request type (Case Workflow registers the leave (absence) and fulfilment editors this way, in `web/src/modules/case-workflow/studio.ts`). The editor receives the value, an `onChange`, and the service's form fields. The Studio stays the one place to configure everything, and each module owns its own editors.

### Not an extension point

- No free scripting: modules extend through typed registries and JSON definitions only. Conditions use the platform's own expression language (parsed, no `eval`, size and depth limits).
- No module may add policies to another area's tables or call another area's tables directly.
- The AI assistant (Phase 6) will use the same public APIs and the service keywords from migration 0402; it gets no extra database access.
