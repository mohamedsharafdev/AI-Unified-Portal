import { Injectable } from '@nestjs/common';
import { evaluateForm, isEmptyValue as isEmpty, type ViewOverrides } from '../shared/form-runtime/form-runtime';
import { FieldTypeRegistry } from './field-types';
import { type FieldSpec, type FormSchema, type SchemaIssue, validateFormSchema } from './form-schema';

export interface ResolvedField {
  key: string;
  type: string;
  label: FieldSpec['label'];
  help?: FieldSpec['help'];
  visible: boolean;
  required: boolean;
  readOnly: boolean;
  prefill?: string;
  width?: FieldSpec['width'];
  value: unknown;
  /** Type settings the client needs to draw the control (options, limits). */
  config: Record<string, unknown>;
}

export interface FieldError {
  field: string;
  code: 'required' | 'invalid' | 'unknown_field' | 'read_only' | 'condition_failed';
  message: string;
}

export type SubmissionResult = { ok: true; data: Record<string, unknown> } | { ok: false; errors: FieldError[] };

/** Values for pre-filled fields, by prefill source (e.g. 'requester.employeeId'). */
export type PrefillValues = Readonly<Record<string, string | undefined>>;

/**
 * The generic Renderer. It executes a form definition: works out which fields
 * are visible and required for the current values, and validates a submission
 * on the server (the client runs the same definition, but only the server
 * result counts). It knows nothing about any task type.
 */
@Injectable()
export class RendererService {
  constructor(readonly types: FieldTypeRegistry) {}

  validateSchema(input: unknown): { schema?: FormSchema; issues: SchemaIssue[] } {
    return validateFormSchema(input, this.types);
  }

  /** Form state for display: every field with its visibility, required flag and current value. */
  resolve(schema: FormSchema, data: Readonly<Record<string, unknown>>, prefill: PrefillValues = {}): ResolvedField[] {
    const { fields } = this.walk(schema, withPrefill(schema, data, prefill), submitView(schema));
    return fields;
  }

  /**
   * Validates submitted values. Draft mode skips required checks (a draft may
   * be incomplete) but still rejects wrong values. The returned data holds only
   * visible fields: values of hidden fields are dropped, never stored.
   */
  validateSubmission(schema: FormSchema, data: unknown, mode: 'submit' | 'draft' = 'submit', prefill: PrefillValues = {}): SubmissionResult {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return { ok: false, errors: [{ field: '', code: 'invalid', message: 'form data must be an object' }] };
    }
    const input = data as Record<string, unknown>;
    const errors: FieldError[] = [];
    const known = new Set(schema.fields.map((f) => f.key));
    for (const k of Object.keys(input)) {
      if (!known.has(k)) errors.push({ field: k, code: 'unknown_field', message: `${k} is not a field of this form` });
    }
    const { fields, errors: condErrors } = this.walk(schema, withPrefill(schema, input, prefill), submitView(schema));
    errors.push(...condErrors);
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      if (!f.visible) continue;
      const spec = schema.fields.find((s) => s.key === f.key)!;
      const supplied = input[f.key];
      if (spec.readOnly && !spec.prefill && supplied !== undefined && !sameValue(supplied, spec.default)) {
        errors.push({ field: f.key, code: 'read_only', message: `${f.key} cannot be changed` });
        continue;
      }
      const value = f.value;
      if (spec.prefill) {
        // Set from the requester's profile, never from the client; an empty profile value is simply absent.
        if (!isEmpty(value)) out[f.key] = value;
        continue;
      }
      if (isEmpty(value)) {
        if (f.required && mode === 'submit') errors.push({ field: f.key, code: 'required', message: `${spec.label.en} is required` });
        continue;
      }
      const def = this.types.get(spec.type)!;
      const parsed = def.value(def.config.parse(spec.config)).safeParse(value);
      if (!parsed.success) {
        errors.push({ field: f.key, code: 'invalid', message: parsed.error.issues[0]?.message ?? 'invalid value' });
        continue;
      }
      out[f.key] = parsed.data;
    }
    return errors.length ? { ok: false, errors } : { ok: true, data: out };
  }

  /**
   * Validates the values of some fields (an approver's stage edits) by their field type.
   * Which fields may change is decided by checkStageEdits (shared form-access).
   */
  validateValues(schema: FormSchema, values: Readonly<Record<string, unknown>>): FieldError[] {
    const errors: FieldError[] = [];
    for (const [k, v] of Object.entries(values)) {
      const spec = schema.fields.find((f) => f.key === k);
      if (!spec) {
        errors.push({ field: k, code: 'unknown_field', message: `${k} is not a field of this form` });
        continue;
      }
      if (isEmpty(v)) continue;
      const def = this.types.get(spec.type)!;
      const parsed = def.value(def.config.parse(spec.config)).safeParse(v);
      if (!parsed.success) errors.push({ field: k, code: 'invalid', message: parsed.error.issues[0]?.message ?? 'invalid value' });
    }
    return errors;
  }

  /** Evaluates fields in declaration order (shared form runtime, the same code the portal runs). */
  private walk(schema: FormSchema, data: Readonly<Record<string, unknown>>, view: ViewOverrides = {}): { fields: ResolvedField[]; errors: FieldError[] } {
    const r = evaluateForm(schema.fields, data, view);
    const fields = schema.fields.map((f, i) => {
      const st = r.fields[i]!;
      return {
        key: f.key, type: f.type, label: f.label, help: f.help, visible: st.visible, required: st.required, readOnly: f.readOnly,
        ...(f.prefill ? { prefill: f.prefill } : {}), ...(f.width ? { width: f.width } : {}), value: st.value, config: f.config,
      };
    });
    const errors = r.errors.map((e): FieldError => ({ field: e.field, code: 'condition_failed', message: e.message }));
    return { fields, errors };
  }
}

/** The requester's view at submit: fields the form keeps for later stages are not shown. */
function submitView(schema: FormSchema): ViewOverrides {
  const hidden = schema.access?.submit?.hidden;
  return hidden?.length ? { hidden: new Set(hidden) } : {};
}

/** Replaces client values of pre-filled fields with the server's. */
function withPrefill(schema: FormSchema, data: Readonly<Record<string, unknown>>, prefill: PrefillValues): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const f of schema.fields) if (f.prefill) out[f.key] = prefill[f.prefill];
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
