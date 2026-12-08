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

export const caseSettingsSchema = z
  .object({ fulfilment: z.array(fulfilmentItemSchema).max(20).default([]) })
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

export const caseSettingsValidator: TypeSettingsValidator = {
  sysClassName: WORKFLOW_CASE,
  validate(settings) {
    const r = caseSettingsSchema.safeParse(settings ?? {});
    if (!r.success) return { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) };
    // Stored without defaults that carry nothing, so an empty setting stays {}.
    return { settings: r.data.fulfilment.length ? r.data : {}, issues: [] };
  },
  describeOutcome(settings, formData) {
    return fulfilmentFor(parseCaseSettings(settings), formData).map((f) => ({ key: f.key, title: f.title }));
  },
};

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
