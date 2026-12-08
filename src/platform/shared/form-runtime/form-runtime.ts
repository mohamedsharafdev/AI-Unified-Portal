/**
 * Form runtime: which fields of a form definition are visible and required for
 * the current values. Pure TypeScript with no Node or Nest dependency, because
 * it runs in two places with one implementation:
 *   - the API (RendererService), whose result is the one that counts
 *   - the portal (web/), so the form shows and hides fields exactly as the
 *     server will validate them
 * Rules: fields are evaluated in declaration order; a condition sees only the
 * non-empty values of visible fields declared before it; a hidden field is
 * never required and has no value.
 */
import { compileCached, ExpressionError } from '../expression/expression';

/** The parts of a field definition the runtime needs (FieldSpec satisfies it). */
export interface RuntimeField {
  key: string;
  required: boolean;
  requiredWhen?: string;
  visibleWhen?: string;
  readOnly: boolean;
  default?: unknown;
  /** Pre-filled by the server (requester profile): the value comes from the data, not from default. */
  prefill?: string;
}

export interface FieldState {
  key: string;
  visible: boolean;
  required: boolean;
  /** The effective value: the default for read-only fields, undefined when hidden. */
  value: unknown;
}

export interface ConditionError {
  field: string;
  message: string;
}

/**
 * Per-view overrides (stage-aware security). hidden: fields this viewer does
 * not see at all (they also do not feed conditions). required: fields this
 * viewer must fill in addition to the form's own rules.
 */
export interface ViewOverrides {
  hidden?: ReadonlySet<string>;
  required?: ReadonlySet<string>;
}

export function evaluateForm(
  fields: readonly RuntimeField[],
  data: Readonly<Record<string, unknown>>,
  view: ViewOverrides = {},
): { fields: FieldState[]; errors: ConditionError[] } {
  const ctx: Record<string, unknown> = {};
  const out: FieldState[] = [];
  const errors: ConditionError[] = [];
  const cond = (key: string, src: string | undefined, fallback: boolean): boolean => {
    if (src === undefined) return fallback;
    try {
      return compileCached(src).test(ctx);
    } catch (e) {
      if (!(e instanceof ExpressionError)) throw e;
      errors.push({ field: key, message: e.message });
      return fallback;
    }
  };
  for (const f of fields) {
    const visible = !view.hidden?.has(f.key) && cond(f.key, f.visibleWhen, true);
    const required = visible && (f.required || view.required?.has(f.key) === true || cond(f.key, f.requiredWhen, false));
    const value = f.readOnly && !f.prefill ? f.default : (data[f.key] ?? f.default);
    if (visible && !isEmptyValue(value)) ctx[f.key] = value;
    out.push({ key: f.key, visible, required, value: visible ? value : undefined });
  }
  return { fields: out, errors };
}

/** Empty for "required" purposes: missing, null, blank text or an empty list. */
export function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}
