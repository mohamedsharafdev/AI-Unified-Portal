/**
 * Stage-aware form security (brief section 8): which fields a viewer sees,
 * edits and must fill, by workflow stage and by role. Pure TypeScript, run by
 * the API (the result that counts) and by the portal (what the user sees), like
 * form-runtime.ts.
 *
 * The form definition may carry an `access` section:
 *   submit.hidden          fields the requester neither sees nor fills (an approver fills them later)
 *   stages[key].editable   fields the approver of that stage may change
 *   stages[key].required   editable fields the approver must fill to approve
 *   stages[key].hidden     fields the approver of that stage does not see
 *   roles[field]           the field's value is shown only to holders of one of these run-time roles
 *                          (and to an approver whose stage may edit it)
 * Without an access section a form behaves as before: the requester fills it,
 * everybody who can see the request reads every answer, approvers edit nothing.
 */
import { evaluateForm, isEmptyValue, type RuntimeField } from './form-runtime';

export interface StageAccess {
  editable?: string[];
  required?: string[];
  hidden?: string[];
}

export interface FormAccess {
  submit?: { hidden?: string[] };
  stages?: Record<string, StageAccess>;
  roles?: Record<string, string[]>;
}

export type Viewer =
  /** The requester filling a new request, a draft, or a request returned to them. */
  | { kind: 'requester' }
  /** The approver (or their delegate) acting at a stage. */
  | { kind: 'approver'; stageKey: string; roles: readonly string[] }
  /** Anyone else who can open the request (requester after submit, past approvers, read-all roles). */
  | { kind: 'reader'; roles: readonly string[] };

export interface FieldAccess {
  key: string;
  visible: boolean;
  editable: boolean;
  required: boolean;
  /** The value this viewer may see; undefined when hidden from them. */
  value: unknown;
}

export type AccessedField = RuntimeField;

/** Field-by-field view of a form for one viewer. Fields keep their declaration order. */
export function viewForm(
  fields: readonly AccessedField[],
  access: FormAccess | undefined,
  data: Readonly<Record<string, unknown>>,
  viewer: Viewer,
): FieldAccess[] {
  if (viewer.kind === 'requester') {
    const hidden = new Set(access?.submit?.hidden ?? []);
    const r = evaluateForm(fields, data, { hidden });
    return fields.map((f, i) => {
      const st = r.fields[i]!;
      return { key: f.key, visible: st.visible, editable: st.visible && !f.readOnly && !f.prefill, required: st.required, value: st.value };
    });
  }
  // After submit the conditions run on the stored answers; nothing is required from a reader.
  const base = evaluateForm(fields, data);
  const stage = viewer.kind === 'approver' ? access?.stages?.[viewer.stageKey] : undefined;
  const editable = new Set(stage?.editable ?? []);
  const required = new Set(stage?.required ?? []);
  const stageHidden = new Set(stage?.hidden ?? []);
  return fields.map((f, i) => {
    const st = base.fields[i]!;
    const canEdit = editable.has(f.key) && st.visible && !f.readOnly && !f.prefill;
    const restrictedTo = access?.roles?.[f.key];
    const roleOk = !restrictedTo || canEdit || restrictedTo.some((role) => viewer.roles.includes(role));
    const visible = st.visible && !stageHidden.has(f.key) && roleOk;
    // A stage-editable field shows what was entered so far (data), not only what conditions kept.
    const value = visible ? (canEdit ? (data[f.key] ?? st.value) : st.value) : undefined;
    return { key: f.key, visible, editable: canEdit, required: canEdit && (required.has(f.key) || st.required), value };
  });
}

export interface StageEditError {
  field: string;
  code: 'not_editable' | 'required';
  message: string;
}

/**
 * Checks an approver's changes at a stage: only fields editable at that stage may
 * change; when approving, the stage's required fields must be filled. Returns the
 * keys that changed. Value validation (types, limits) is the Renderer's job.
 */
export function checkStageEdits(
  fields: readonly AccessedField[],
  access: FormAccess | undefined,
  current: Readonly<Record<string, unknown>>,
  edits: Readonly<Record<string, unknown>>,
  stageKey: string,
  roles: readonly string[],
  approving: boolean,
): { errors: StageEditError[]; changed: string[]; merged: Record<string, unknown> } {
  const view = viewForm(fields, access, current, { kind: 'approver', stageKey, roles });
  const byKey = new Map(view.map((v) => [v.key, v]));
  const errors: StageEditError[] = [];
  const changed: string[] = [];
  const merged: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(edits)) {
    const fa = byKey.get(k);
    if (!fa || !fa.editable) {
      if (JSON.stringify(v) !== JSON.stringify(current[k])) errors.push({ field: k, code: 'not_editable', message: `${k} cannot be changed at this stage` });
      continue;
    }
    if (isEmptyValue(v)) delete merged[k];
    else merged[k] = typeof v === 'string' ? v.trim() : v;
    if (JSON.stringify(merged[k]) !== JSON.stringify(current[k])) changed.push(k);
  }
  if (approving) {
    const after = viewForm(fields, access, merged, { kind: 'approver', stageKey, roles });
    for (const fa of after) {
      if (fa.required && isEmptyValue(merged[fa.key])) errors.push({ field: fa.key, code: 'required', message: `${fa.key} is required to approve` });
    }
  }
  return { errors, changed, merged };
}
