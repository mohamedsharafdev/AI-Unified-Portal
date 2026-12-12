/**
 * What a placeholder can be filled with. A mapping value is one of:
 *   field:<key>          a form field's answer, formatted for the template's language
 *   request.* / requester.* / today   facts about the request (below)
 *   text:<anything>      fixed text typed in the Studio
 *   ''                   left empty
 */
export const SYSTEM_SOURCES = [
  'request.number',
  'request.title',
  'request.service',
  'request.submittedDate',
  'request.approvedDate',
  'requester.displayName',
  'requester.email',
  'requester.employeeId',
  'requester.department',
  'requester.jobTitle',
  'requester.branch',
  'today',
] as const;
export type SystemSource = (typeof SYSTEM_SOURCES)[number];

export const SOURCE_PATTERN = /^(|field:[a-z][a-zA-Z0-9_]{0,63}|text:[\s\S]{0,500}|request\.[a-zA-Z]+|requester\.[a-zA-Z]+|today)$/;

export interface FieldInfo {
  key: string;
  type: string;
  label: { en: string; ar?: string };
  options?: { value: string; label: { en: string; ar?: string } }[];
}

export type Locale = 'ar' | 'en';

/** Arabic uses Western digits, as the portal does everywhere. */
export const intlLocale = (l: Locale) => (l === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB');

export function formatDate(d: Date | string | null | undefined, l: Locale, timeZone: string): string {
  if (!d) return '';
  return new Intl.DateTimeFormat(intlLocale(l), { day: 'numeric', month: 'long', year: 'numeric', timeZone }).format(new Date(d));
}

export function formatTime(d: Date | string, l: Locale, timeZone: string): string {
  return new Intl.DateTimeFormat(intlLocale(l), { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(new Date(d));
}

const label = (t: { en: string; ar?: string }, l: Locale) => (l === 'ar' && t.ar) || t.en;

/** A form answer as text in the template's language. */
export function formatValue(field: FieldInfo | undefined, value: unknown, l: Locale, timeZone: string, userNames: Record<string, string>): string {
  if (value === null || value === undefined || value === '') return '';
  const opt = (v: unknown) => {
    const o = field?.options?.find((x) => x.value === v);
    return o ? label(o.label, l) : String(v);
  };
  switch (field?.type) {
    case 'boolean':
      return value === true ? (l === 'ar' ? 'نعم' : 'Yes') : l === 'ar' ? 'لا' : 'No';
    case 'select':
      return opt(value);
    case 'multiselect':
      return Array.isArray(value) ? value.map(opt).join(l === 'ar' ? '، ' : ', ') : opt(value);
    case 'number':
      return typeof value === 'number' ? new Intl.NumberFormat(intlLocale(l)).format(value) : String(value);
    case 'date':
      // A plain date: no time zone shift.
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDate(`${value}T12:00:00Z`, l, 'UTC') : String(value);
    case 'user':
      return userNames[String(value)] ?? '';
    case 'attachment': {
      const n = Array.isArray(value) ? value.length : 1;
      return l === 'ar' ? `${n} ${n === 1 ? 'ملف' : 'ملفات'}` : `${n} file${n === 1 ? '' : 's'}`;
    }
    default:
      if (Array.isArray(value)) return value.map(String).join(', ');
      if (typeof value === 'object') return '';
      return String(value);
  }
}

/** The mapping the Studio proposes: a placeholder named like a field or a source is filled from it. */
export function suggestMapping(placeholders: string[], fields: FieldInfo[], current: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const byKey = new Map(fields.map((f) => [f.key.toLowerCase(), f.key]));
  const byLabel = new Map(fields.flatMap((f) => [[f.label.en.trim().toLowerCase(), f.key], ...(f.label.ar ? [[f.label.ar.trim(), f.key]] : [])] as [string, string][]));
  for (const p of placeholders) {
    if (current[p] !== undefined) {
      out[p] = current[p];
      continue;
    }
    const k = byKey.get(p.toLowerCase()) ?? byLabel.get(p.trim().toLowerCase()) ?? byLabel.get(p.trim());
    if (k) out[p] = `field:${k}`;
    else if ((SYSTEM_SOURCES as readonly string[]).includes(p)) out[p] = p;
    else out[p] = '';
  }
  return out;
}
