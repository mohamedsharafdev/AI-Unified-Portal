import { Injectable } from '@nestjs/common';
import { compileCached, ExpressionError } from '../shared/expression/expression';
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
  resolve(schema: FormSchema, data: Readonly<Record<string, unknown>>): ResolvedField[] {
    const { fields } = this.walk(schema, data);
    return fields;
  }

  /**
   * Validates submitted values. Draft mode skips required checks (a draft may
   * be incomplete) but still rejects wrong values. The returned data holds only
   * visible fields: values of hidden fields are dropped, never stored.
   */
  validateSubmission(schema: FormSchema, data: unknown, mode: 'submit' | 'draft' = 'submit'): SubmissionResult {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return { ok: false, errors: [{ field: '', code: 'invalid', message: 'form data must be an object' }] };
    }
    const input = data as Record<string, unknown>;
    const errors: FieldError[] = [];
    const known = new Set(schema.fields.map((f) => f.key));
    for (const k of Object.keys(input)) {
      if (!known.has(k)) errors.push({ field: k, code: 'unknown_field', message: `${k} is not a field of this form` });
    }
    const { fields, errors: condErrors } = this.walk(schema, input);
    errors.push(...condErrors);
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      if (!f.visible) continue;
      const spec = schema.fields.find((s) => s.key === f.key)!;
      const supplied = input[f.key];
      if (spec.readOnly && supplied !== undefined && !sameValue(supplied, spec.default)) {
        errors.push({ field: f.key, code: 'read_only', message: `${f.key} cannot be changed` });
        continue;
      }
      const value = f.value;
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

  /** Evaluates fields in declaration order; hidden fields are absent from later conditions. */
  private walk(schema: FormSchema, data: Readonly<Record<string, unknown>>): { fields: ResolvedField[]; errors: FieldError[] } {
    const ctx: Record<string, unknown> = {};
    const fields: ResolvedField[] = [];
    const errors: FieldError[] = [];
    const cond = (key: string, src: string | undefined, fallback: boolean): boolean => {
      if (src === undefined) return fallback;
      try {
        return compileCached(src).test(ctx);
      } catch (e) {
        if (!(e instanceof ExpressionError)) throw e;
        errors.push({ field: key, code: 'condition_failed', message: e.message });
        return fallback;
      }
    };
    for (const f of schema.fields) {
      const visible = cond(f.key, f.visibleWhen, true);
      const required = visible && (f.required || cond(f.key, f.requiredWhen, false));
      const value = f.readOnly ? f.default : (data[f.key] ?? f.default);
      if (visible && !isEmpty(value)) ctx[f.key] = value;
      fields.push({ key: f.key, type: f.type, label: f.label, help: f.help, visible, required, readOnly: f.readOnly, value: visible ? value : undefined, config: f.config });
    }
    return { fields, errors };
  }
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
