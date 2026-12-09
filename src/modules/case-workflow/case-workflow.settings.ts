import { z } from 'zod';
import type { TypeSettingsValidator } from '../../platform/catalog/public-api';
import { localizedText } from '../../platform/renderer/public-api';
import { compile, ExpressionError } from '../../platform/shared/expression/expression';
import { WORKFLOW_CASE } from './constants';

/**
 * Case Workflow's per-service settings (service_version.type_settings), designed in
 * the Studio with the service and frozen with its version:
 *   fulfilment  tasks created when a request is approved, each for a group, optionally
 *               only when a condition over the answers holds. The request closes when
 *               every fulfilment task is done.
 *   absence     for leave-type services: when a request is approved, the requester's
 *               approvals are delegated for the dates in two date fields, to the person
 *               in a user field, or to the requester's manager when that is empty.
 */
export const fulfilmentItemSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    title: localizedText,
    instructions: localizedText.optional(),
    assignToGroupId: z.uuid(),
    condition: z.string().min(1).max(2000).optional(),
  })
  .strict();

const fieldKey = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/);

export const absenceSchema = z
  .object({ fromField: fieldKey, toField: fieldKey, delegateField: fieldKey.optional() })
  .strict()
  .refine((a) => a.fromField !== a.toField, { message: 'the first and last day must be different fields', path: ['toField'] });

export const caseSettingsSchema = z
  .object({ fulfilment: z.array(fulfilmentItemSchema).max(20).default([]), absence: absenceSchema.optional() })
  .strict()
  .superRefine((s, ctx) => {
    const keys = new Set<string>();
    s.fulfilment.forEach((f, i) => {
      if (keys.has(f.key)) ctx.addIssue({ code: 'custom', path: ['fulfilment', i, 'key'], message: `duplicate fulfilment key ${f.key}` });
      keys.add(f.key);
      if (f.condition) {
        try {
          compile(f.condition);
        } catch (e) {
          if (!(e instanceof ExpressionError)) throw e;
          ctx.addIssue({ code: 'custom', path: ['fulfilment', i, 'condition'], message: e.message });
        }
      }
    });
  });
export type CaseSettings = z.infer<typeof caseSettingsSchema>;
export type FulfilmentItem = z.infer<typeof fulfilmentItemSchema>;
export type AbsenceSettings = z.infer<typeof absenceSchema>;

export const caseSettingsValidator: TypeSettingsValidator = {
  sysClassName: WORKFLOW_CASE,
  validate(settings) {
    const r = caseSettingsSchema.safeParse(settings ?? {});
    if (!r.success) return { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) };
    // Stored without defaults that carry nothing, so an empty setting stays {}.
    const out: Record<string, unknown> = {};
    if (r.data.fulfilment.length) out.fulfilment = r.data.fulfilment;
    if (r.data.absence) out.absence = r.data.absence;
    return { settings: out, issues: [] };
  },
  checkAgainstForm(settings, fields) {
    const a = parseCaseSettings(settings).absence;
    if (!a) return [];
    const types = new Map(fields.map((f) => [f.key, f.type]));
    const want: [keyof AbsenceSettings, string][] = [
      ['fromField', 'date'],
      ['toField', 'date'],
      ['delegateField', 'user'],
    ];
    return want.flatMap(([k, type]) => {
      const key = a[k];
      if (!key) return [];
      const actual = types.get(key);
      if (!actual) return [{ path: `absence.${k}`, message: `field ${key} is not on the form` }];
      return actual === type ? [] : [{ path: `absence.${k}`, message: `field ${key} must be a ${type} field` }];
    });
  },
  describeOutcome(settings, formData) {
    const parsed = parseCaseSettings(settings);
    const out = fulfilmentFor(parsed, formData).map((f) => ({ key: f.key, title: f.title }));
    const absence = absenceFor(parsed, formData);
    if (absence) {
      out.unshift({
        key: 'absence_delegation',
        title: {
          en: `Approvals delegated from ${absence.from} to ${absence.to}`,
          ar: `تفويض الموافقات من ${absence.from} إلى ${absence.to}`,
        },
      });
    }
    return out;
  },
};

/**
 * The absence a request covers: its first and last day (inclusive) and the delegate
 * chosen on the form, or null when the service has no absence setting or the dates are missing.
 */
export function absenceFor(settings: CaseSettings, formData: Record<string, unknown>): { from: string; to: string; delegateId: string | null } | null {
  const a = settings.absence;
  if (!a) return null;
  const from = formData[a.fromField];
  const to = formData[a.toField];
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (typeof from !== 'string' || typeof to !== 'string' || !iso.test(from) || !iso.test(to) || to < from) return null;
  const d = a.delegateField ? formData[a.delegateField] : undefined;
  return { from, to, delegateId: typeof d === 'string' && d ? d : null };
}

/** Fulfilment items that apply to a request with these answers. */
export function fulfilmentFor(settings: CaseSettings, formData: Record<string, unknown>): FulfilmentItem[] {
  return settings.fulfilment.filter((f) => {
    if (!f.condition) return true;
    try {
      return compile(f.condition).test(formData);
    } catch {
      return false;
    }
  });
}

export function parseCaseSettings(raw: unknown): CaseSettings {
  const r = caseSettingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : { fulfilment: [] };
}
