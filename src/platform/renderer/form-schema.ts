import { z } from 'zod';
import { compile, ExpressionError } from '../shared/expression/expression';
import type { FormAccess } from '../shared/form-runtime/form-access';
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

/** What a field can take from an invoice: the five ZATCA QR values, the invoice number, or the text after chosen words. */
export const INVOICE_PARTS = ['seller', 'vatNumber', 'date', 'total', 'vat', 'invoiceNumber', 'label'] as const;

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
  /** Value set by the server from the requester's SSO profile (read-only). */
  prefill: z.string().optional(),
  /** How much of a desktop form row the field takes; phones always show one field per row. */
  width: z.enum(['full', 'half', 'third']).optional(),
  /**
   * Filled in the browser from an invoice attached in an earlier attachment field: the
   * ZATCA QR code first, then the PDF's text, then text recognition on the picture. The
   * requester sees and can change the value; nothing is read on the server.
   */
  fromInvoice: z
    .object({
      attachment: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/),
      read: z.enum(INVOICE_PARTS),
      /** Words printed before the value on the invoice, in Arabic or English (e.g. "Supplier", "المورد"). */
      anchors: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
    })
    .strict()
    .optional(),
});
export type InvoicePart = (typeof INVOICE_PARTS)[number];
const COMMON_KEYS = new Set(Object.keys(commonField.shape));

/** Data sources a field can be pre-filled from (extension point: add a source here and in prefillValues). */
export const PREFILL_SOURCES = [
  'requester.displayName',
  'requester.email',
  'requester.employeeId',
  'requester.department',
  'requester.branch',
  'requester.jobTitle',
] as const;

/** A built-in source, or a profile field of the organisation's own (requester.custom.<key>). */
export const isPrefillSource = (s: string): boolean =>
  (PREFILL_SOURCES as readonly string[]).includes(s) || /^requester\.custom\.[a-z][a-zA-Z0-9]{1,39}$/.test(s);

const fieldList = z.array(z.string()).max(200);
const stageKey = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const runtimeRole = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, 'role must look like area.name');

export const formAccessShape = z
  .object({
    submit: z.object({ hidden: fieldList.optional() }).strict().optional(),
    stages: z.record(stageKey, z.object({ editable: fieldList.optional(), required: fieldList.optional(), hidden: fieldList.optional() }).strict()).optional(),
    roles: z.record(z.string(), z.array(runtimeRole).min(1).max(20)).optional(),
  })
  .strict();

export const formSchemaShape = z
  .object({
    fields: z.array(z.looseObject(commonField.shape)).min(1).max(200),
    access: formAccessShape.optional(),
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
  prefill?: string;
  fromInvoice?: { attachment: string; read: InvoicePart; anchors?: string[] };
  /** Desktop width: half or a third of the row (full when absent). */
  width?: 'half' | 'third';
  /** Type-specific settings, validated by the field type. */
  config: Record<string, unknown>;
}

export interface FormSchema {
  fields: FieldSpec[];
  /** Stage- and role-aware access rules (see shared/form-runtime/form-access.ts). */
  access?: FormAccess;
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
    const { key, type, label, help, required, requiredWhen, visibleWhen, readOnly, default: dflt, prefill, fromInvoice, width } = raw;
    if (fromInvoice) {
      const src = parsed.data.fields.findIndex((f) => f.key === fromInvoice.attachment);
      if (src < 0 || src >= i || parsed.data.fields[src]!.type !== 'attachment') {
        issues.push({ path: `${at}.fromInvoice.attachment`, message: `${fromInvoice.attachment} must be an attachment field placed before ${key}` });
      }
      if (fromInvoice.read === 'label' && !fromInvoice.anchors?.length) issues.push({ path: `${at}.fromInvoice.anchors`, message: 'give the words printed before the value' });
      if (!['text', 'textarea', 'number', 'date'].includes(type)) issues.push({ path: `${at}.fromInvoice`, message: 'only text, number and date fields can be filled from an invoice' });
      if (prefill !== undefined) issues.push({ path: `${at}.fromInvoice`, message: 'a pre-filled field cannot also be filled from an invoice' });
    }
    if (prefill !== undefined) {
      if (!isPrefillSource(prefill)) issues.push({ path: `${at}.prefill`, message: `unknown prefill source ${prefill}` });
      if (dflt !== undefined) issues.push({ path: `${at}.prefill`, message: 'a pre-filled field cannot also have a default' });
      if (type !== 'text') issues.push({ path: `${at}.prefill`, message: 'only text fields can be pre-filled' });
    }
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
    if (readOnly && (required || requiredWhen) && dflt === undefined && prefill === undefined) {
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
    fields.push({
      key, type, label, help, required: required ?? false, requiredWhen, visibleWhen,
      // A pre-filled field is read-only by definition.
      readOnly: (readOnly ?? false) || prefill !== undefined, default: dflt, config,
      ...(prefill !== undefined ? { prefill } : {}),
      ...(fromInvoice ? { fromInvoice } : {}),
      ...(width && width !== 'full' ? { width } : {}),
    });
  });
  const access = parsed.data.access;
  if (access) issues.push(...checkAccess(access, declared));
  if (issues.length) return { issues };
  return { schema: access ? { fields, access } : { fields }, issues };
}

/** Every field named in the access section must exist on the form. Stage keys are checked against the workflow at service level. */
function checkAccess(access: FormAccess, keys: ReadonlySet<string>): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const check = (path: string, list: readonly string[] | undefined) =>
    list?.forEach((k, i) => {
      if (!keys.has(k)) issues.push({ path: `${path}.${i}`, message: `field '${k}' is not on the form` });
    });
  check('access.submit.hidden', access.submit?.hidden);
  for (const [s, a] of Object.entries(access.stages ?? {})) {
    check(`access.stages.${s}.editable`, a.editable);
    check(`access.stages.${s}.required`, a.required);
    check(`access.stages.${s}.hidden`, a.hidden);
    a.required?.forEach((k, i) => {
      if (!a.editable?.includes(k)) issues.push({ path: `access.stages.${s}.required.${i}`, message: `field '${k}' is required at stage ${s} but not editable there` });
    });
    a.editable?.forEach((k, i) => {
      if (a.hidden?.includes(k)) issues.push({ path: `access.stages.${s}.editable.${i}`, message: `field '${k}' cannot be both editable and hidden at stage ${s}` });
    });
  }
  for (const k of Object.keys(access.roles ?? {})) if (!keys.has(k)) issues.push({ path: `access.roles.${k}`, message: `field '${k}' is not on the form` });
  return issues;
}

/** Stage keys an access section refers to (checked against the service's workflow). */
export function accessStageKeys(schema: FormSchema): string[] {
  return Object.keys(schema.access?.stages ?? {});
}

/** Field keys a set of expressions may use when the form is the context (e.g. approval conditions). */
export function fieldKeys(schema: FormSchema): Set<string> {
  return new Set(schema.fields.map((f) => f.key));
}
