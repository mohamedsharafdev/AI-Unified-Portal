import { z } from 'zod';
import { compile, ExpressionError } from '../shared/expression/expression';
import { type FieldTypeRegistry, localizedText } from './field-types';

/**
 * Form definition (JSON, versioned in form_version.schema). Shape:
 * { fields: [{ key, type, label: {en, ar?}, help?, required?, requiredWhen?,
 *   visibleWhen?, readOnly?, default?, ...type settings }] }
 * Conditions are expressions of the safe expression language over the values
 * of fields declared before the field (declaration order = evaluation order,
 * so conditions can never form a cycle).
 */
const RESERVED_KEYS = new Set(['true', 'false', 'null', 'and', 'or', 'not', 'in']);

const commonField = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-zA-Z0-9_]{0,63}$/, 'key must start with a lowercase letter and contain only letters, digits and _')
    .refine((k) => !RESERVED_KEYS.has(k), 'key is a reserved word'),
  type: z.string().min(1),
  label: localizedText,
  help: localizedText.optional(),
  required: z.boolean().optional(),
  requiredWhen: z.string().min(1).max(2000).optional(),
  visibleWhen: z.string().min(1).max(2000).optional(),
  readOnly: z.boolean().optional(),
  default: z.unknown().optional(),
});
const COMMON_KEYS = new Set(Object.keys(commonField.shape));

export const formSchemaShape = z
  .object({
    fields: z.array(z.looseObject(commonField.shape)).min(1).max(200),
  })
  .strict();

export interface FieldSpec {
  key: string;
  type: string;
  label: z.infer<typeof localizedText>;
  help?: z.infer<typeof localizedText>;
  required: boolean;
  requiredWhen?: string;
  visibleWhen?: string;
  readOnly: boolean;
  default?: unknown;
  /** Type-specific settings, validated by the field type. */
  config: Record<string, unknown>;
}

export interface FormSchema {
  fields: FieldSpec[];
}

export interface SchemaIssue {
  path: string;
  message: string;
}

/** Validates a form definition against the field type registry. Pure; used on save, publish and import. */
export function validateFormSchema(input: unknown, types: FieldTypeRegistry): { schema?: FormSchema; issues: SchemaIssue[] } {
  const parsed = formSchemaShape.safeParse(input);
  if (!parsed.success) {
    return { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) };
  }
  const issues: SchemaIssue[] = [];
  const declared = new Set<string>();
  const fields: FieldSpec[] = [];
  parsed.data.fields.forEach((raw, i) => {
    const at = `fields.${i}`;
    const { key, type, label, help, required, requiredWhen, visibleWhen, readOnly, default: dflt } = raw;
    if (declared.has(key)) issues.push({ path: `${at}.key`, message: `duplicate field key ${key}` });
    const def = types.get(type);
    const config = Object.fromEntries(Object.entries(raw).filter(([k]) => !COMMON_KEYS.has(k)));
    if (!def) {
      issues.push({ path: `${at}.type`, message: `unknown field type ${type}` });
    } else {
      const c = def.config.safeParse(config);
      if (!c.success) {
        for (const iss of c.error.issues) issues.push({ path: [at, ...iss.path].join('.'), message: iss.message });
      } else if (dflt !== undefined) {
        const v = def.value(c.data).safeParse(dflt);
        if (!v.success) issues.push({ path: `${at}.default`, message: `default is not a valid ${type} value` });
      }
    }
    if (required && requiredWhen) issues.push({ path: `${at}.requiredWhen`, message: 'use either required or requiredWhen, not both' });
    if (readOnly && (required || requiredWhen) && dflt === undefined) {
      issues.push({ path: `${at}.readOnly`, message: 'a required read-only field needs a default' });
    }
    for (const [prop, src] of [['visibleWhen', visibleWhen], ['requiredWhen', requiredWhen]] as const) {
      if (src === undefined) continue;
      try {
        const expr = compile(src);
        for (const f of expr.fields) {
          if (!declared.has(f)) issues.push({ path: `${at}.${prop}`, message: `condition reads ${f}, which is not a field declared before ${key}` });
        }
      } catch (e) {
        if (!(e instanceof ExpressionError)) throw e;
        issues.push({ path: `${at}.${prop}`, message: e.message });
      }
    }
    declared.add(key);
    fields.push({ key, type, label, help, required: required ?? false, requiredWhen, visibleWhen, readOnly: readOnly ?? false, default: dflt, config });
  });
  return issues.length ? { issues } : { schema: { fields }, issues };
}

/** Field keys a set of expressions may use when the form is the context (e.g. approval conditions). */
export function fieldKeys(schema: FormSchema): Set<string> {
  return new Set(schema.fields.map((f) => f.key));
}
