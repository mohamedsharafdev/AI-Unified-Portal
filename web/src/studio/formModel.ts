import type { FieldSpec, FormAccess, FormSchema, LocalizedText } from '../api/types';

/**
 * A form as stored and edited: type settings (options, maxLength, ...) sit on the
 * field itself. The runtime shape (FieldSpec) moves them under `config`, which
 * is what the server's renderer does; normalizeForm mirrors it for previews.
 */
export interface RawField {
  key: string;
  type: string;
  label: LocalizedText;
  help?: LocalizedText;
  required?: boolean;
  requiredWhen?: string;
  visibleWhen?: string;
  readOnly?: boolean;
  default?: unknown;
  prefill?: string;
  fromInvoice?: FieldSpec['fromInvoice'];
  width?: 'full' | 'half' | 'third';
  [setting: string]: unknown;
}

export interface RawForm {
  fields: RawField[];
  access?: FormAccess;
}

const COMMON = new Set(['key', 'type', 'label', 'help', 'required', 'requiredWhen', 'visibleWhen', 'readOnly', 'default', 'prefill', 'fromInvoice', 'width']);

export function normalizeField(f: RawField): FieldSpec {
  const config: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) if (!COMMON.has(k)) config[k] = v;
  return {
    key: f.key,
    type: f.type,
    label: f.label,
    help: f.help && f.help.en ? f.help : undefined,
    required: !!f.required,
    requiredWhen: f.requiredWhen || undefined,
    visibleWhen: f.visibleWhen || undefined,
    readOnly: !!f.readOnly || !!f.prefill,
    default: f.default,
    prefill: f.prefill || undefined,
    fromInvoice: f.fromInvoice,
    ...(f.width && f.width !== 'full' ? { width: f.width } : {}),
    config,
  };
}

export function normalizeForm(raw: RawForm | FormSchema): FormSchema {
  return { fields: (raw.fields as RawField[]).map(normalizeField), access: raw.access };
}

/** How a field behaves at one approval stage, as one choice. */
export type StageMode = 'hidden' | 'read' | 'edit' | 'required';

export function stageMode(access: FormAccess | undefined, stage: string, key: string): StageMode {
  const s = access?.stages?.[stage];
  if (s?.hidden?.includes(key)) return 'hidden';
  if (s?.required?.includes(key)) return 'required';
  if (s?.editable?.includes(key)) return 'edit';
  return 'read';
}

const drop = (list: string[] | undefined, key: string) => (list ?? []).filter((k) => k !== key);
const nonEmpty = <T extends Record<string, unknown>>(o: T): T | undefined => {
  const out = Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && v && !Array.isArray(v) && Object.keys(v).length === 0),
    ),
  );
  return Object.keys(out).length ? (out as T) : undefined;
};

export function setStageMode(access: FormAccess | undefined, stage: string, key: string, mode: StageMode): FormAccess | undefined {
  const s = access?.stages?.[stage] ?? {};
  const next = {
    hidden: mode === 'hidden' ? [...drop(s.hidden, key), key] : drop(s.hidden, key),
    editable: mode === 'edit' || mode === 'required' ? [...drop(s.editable, key), key] : drop(s.editable, key),
    required: mode === 'required' ? [...drop(s.required, key), key] : drop(s.required, key),
  };
  const stages = { ...(access?.stages ?? {}), [stage]: nonEmpty(next) ?? {} };
  return tidyAccess({ ...access, stages });
}

export function setSubmitHidden(access: FormAccess | undefined, key: string, hidden: boolean): FormAccess | undefined {
  const list = drop(access?.submit?.hidden, key);
  return tidyAccess({ ...access, submit: { hidden: hidden ? [...list, key] : list } });
}

export function setRoles(access: FormAccess | undefined, key: string, roles: string[]): FormAccess | undefined {
  const r = { ...(access?.roles ?? {}) };
  if (roles.length) r[key] = roles;
  else delete r[key];
  return tidyAccess({ ...access, roles: r });
}

/** Removes empty lists and objects, so the saved JSON stays as small as the hand-written one. */
export function tidyAccess(a: FormAccess | undefined): FormAccess | undefined {
  if (!a) return undefined;
  const stages = a.stages
    ? Object.fromEntries(
        Object.entries(a.stages)
          .map(([k, v]) => [k, nonEmpty(v) ?? {}])
          .filter(([, v]) => Object.keys(v as object).length),
      )
    : undefined;
  return nonEmpty({
    submit: a.submit ? nonEmpty(a.submit) : undefined,
    stages: stages && Object.keys(stages).length ? stages : undefined,
    roles: a.roles && Object.keys(a.roles).length ? a.roles : undefined,
  });
}

/** Renames a field everywhere the form refers to it (access lists and roles). */
export function renameInAccess(a: FormAccess | undefined, from: string, to: string): FormAccess | undefined {
  if (!a) return a;
  const swap = (l?: string[]) => l?.map((k) => (k === from ? to : k));
  const roles = a.roles ? Object.fromEntries(Object.entries(a.roles).map(([k, v]) => [k === from ? to : k, v])) : undefined;
  return {
    submit: a.submit ? { hidden: swap(a.submit.hidden) } : undefined,
    stages: a.stages
      ? Object.fromEntries(Object.entries(a.stages).map(([k, s]) => [k, { editable: swap(s.editable), required: swap(s.required), hidden: swap(s.hidden) }]))
      : undefined,
    roles,
  };
}

export function removeFromAccess(a: FormAccess | undefined, key: string): FormAccess | undefined {
  if (!a) return a;
  const roles = { ...(a.roles ?? {}) };
  delete roles[key];
  return tidyAccess({
    submit: a.submit ? { hidden: drop(a.submit.hidden, key) } : undefined,
    stages: a.stages
      ? Object.fromEntries(
          Object.entries(a.stages).map(([k, s]) => [k, { editable: drop(s.editable, key), required: drop(s.required, key), hidden: drop(s.hidden, key) }]),
        )
      : undefined,
    roles,
  });
}

/** A key that reads like the label (camelCase, ASCII), unique in the form. */
export function keyFromLabel(label: string, taken: string[]): string {
  const words = label
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let base = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join('') || 'field';
  if (!/^[a-z]/.test(base)) base = `field${base}`;
  base = base.slice(0, 56);
  let k = base;
  for (let n = 2; taken.includes(k); n++) k = `${base}${n}`;
  return k;
}
