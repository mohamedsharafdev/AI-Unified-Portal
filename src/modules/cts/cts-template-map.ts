import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

/**
 * Field mapping for memo templates: a Word template marks where the memo's details go either with
 * {{marks}} typed in the text, or with Word bookmarks (Insert > Bookmark), as many organisations'
 * existing templates do. Studio admins say which memo field each bookmark holds; the mapping is
 * applied when a memo starts from the template, by writing the field's {{mark}} into the bookmark.
 */

/** The memo fields a template place can hold. "body" is where the memo is written. */
export const MEMO_FIELDS = ['from', 'to', 'date', 'reference', 'subject', 'author', 'designated', 'body'] as const;
export type MemoField = (typeof MEMO_FIELDS)[number];
/** Bookmark name to memo field. Bookmarks left out are not used. */
export type FieldMap = Record<string, MemoField>;

export interface TemplateSlot {
  /** The bookmark's name in the Word file. */
  name: string;
  /** Where it sits: the page itself, or its header or footer (repeated on every page). */
  part: 'body' | 'header' | 'footer';
  /** The words printed just before it (its label in the template, e.g. "From:"), if any. */
  label: string;
  /** The field it most likely holds, from its name or label. */
  suggested: MemoField | null;
}

export interface TemplatePlaces {
  slots: TemplateSlot[];
  /** {{marks}} already typed in the template (these need no mapping). */
  marks: string[];
}

const PART = /^word\/(document|header\d*|footer\d*)\.xml$/;
const MARK = /\{\{\s*([\p{L}\p{N}_.\- ]{1,64}?)\s*\}\}/gu;
const BOOKMARK = /<w:bookmarkStart\b[^>]*?w:name="([^"]+)"[^>]*\/>/g;

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The text of a run of Word XML, paragraph ends as line breaks. */
function textOf(xml: string): string {
  let out = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:tab\/>|<w:tab \/>/g)) out += m[0].startsWith('</w:p') ? '\n' : m[0].startsWith('<w:tab') ? ' ' : unescape(m[1]!);
  return out;
}

/** Word parts with text: the page first, then headers and footers. */
function textParts(files: Record<string, Uint8Array>): string[] {
  return Object.keys(files)
    .filter((n) => PART.test(n))
    .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)));
}

const partKind = (path: string): TemplateSlot['part'] => (path.includes('header') ? 'header' : path.includes('footer') ? 'footer' : 'body');

/** Hints for each field, matched against a bookmark's name and its label (English and Arabic). */
const HINTS: [MemoField, RegExp][] = [
  ['reference', /ref|serial|number|^no\b|رقم|مرجع/i],
  ['date', /date|تاريخ/i],
  ['subject', /subject|title|موضوع/i],
  ['designated', /attention|attn|designat|عناية/i],
  ['to', /recep|recip|^to\b|addressee|إلى|الى|السادة/i],
  ['from', /sender|^from\b|من\s*:?$|^من\b|الجهة/i],
  ['author', /creator|author|prepar|writer|إعداد|اعداد|محرر/i],
  ['body', /body|content|نص|المحتوى/i],
];

export function suggestField(name: string, label: string): MemoField | null {
  const clean = (s: string) => s.replace(/^document/i, '').replace(/[:：\s]+$/u, '').trim();
  for (const text of [clean(name), clean(label)]) {
    if (!text) continue;
    for (const [field, re] of HINTS) if (re.test(text)) return field;
  }
  return null;
}

/** The places a template offers: its bookmarks (with the label before each) and the marks it already has. */
export function templatePlaces(template: Uint8Array): TemplatePlaces {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(template);
  } catch {
    return { slots: [], marks: [] };
  }
  const slots: TemplateSlot[] = [];
  const marks = new Set<string>();
  const seen = new Set<string>();
  // In reading order: headers, the page, footers.
  const rank = (p: string) => (p.includes('header') ? 0 : p.includes('footer') ? 2 : 1);
  for (const path of textParts(files).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
    const xml = strFromU8(files[path]!);
    for (const m of textOf(xml).matchAll(MARK)) marks.add(m[1]!.trim());
    for (const m of xml.matchAll(BOOKMARK)) {
      const name = m[1]!;
      // Word's own hidden bookmarks (_GoBack, _Toc…) are not places.
      if (name.startsWith('_') || seen.has(name)) continue;
      seen.add(name);
      const before = textOf(xml.slice(Math.max(0, m.index! - 4000), m.index!));
      const label =
        before
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .pop()
          ?.slice(-40) ?? '';
      slots.push({ name, part: partKind(path), label, suggested: suggestField(name, label) });
    }
  }
  return { slots, marks: [...marks] };
}

/** The suggested mapping for a new template: each field on at most one bookmark (the first that fits). */
export function suggestedMap(template: Uint8Array): FieldMap {
  const map: FieldMap = {};
  const used = new Set<MemoField>();
  for (const s of templatePlaces(template).slots) {
    if (s.suggested && !used.has(s.suggested)) {
      map[s.name] = s.suggested;
      used.add(s.suggested);
    }
  }
  return map;
}

/**
 * Writes each mapped field's {{mark}} into its bookmark, in the formatting of the text around it.
 * `text` overrides what is written (the Studio's preview writes numbered labels instead).
 */
export function writeMarks(
  files: Record<string, Uint8Array>,
  map: Record<string, string>,
  text?: (name: string, field: string) => string,
  extraRPr?: (name: string) => string,
): void {
  for (const path of textParts(files)) {
    let xml = strFromU8(files[path]!);
    let changed = false;
    xml = xml.replace(BOOKMARK, (tag: string, name: string, at: number) => {
      const field = map[name];
      if (!field) return tag;
      changed = true;
      const para = xml.lastIndexOf('<w:p ', at) > xml.lastIndexOf('<w:p>', at) ? xml.lastIndexOf('<w:p ', at) : xml.lastIndexOf('<w:p>', at);
      const inPara = para >= 0 ? xml.slice(para, at) : '';
      // The formatting of the run just before it, else of the paragraph's mark, else none.
      const runs = [...inPara.matchAll(/<w:r\b[^>]*>\s*(<w:rPr>[\s\S]*?<\/w:rPr>)/g)];
      let rPr = runs.pop()?.[1] ?? /<w:pPr>[\s\S]*?(<w:rPr>[\s\S]*?<\/w:rPr>)[\s\S]*?<\/w:pPr>/.exec(inPara)?.[1] ?? '';
      const extra = extraRPr?.(name);
      if (extra) rPr = rPr ? rPr.replace('</w:rPr>', `${extra}</w:rPr>`) : `<w:rPr>${extra}</w:rPr>`;
      const value = (text ? text(name, field) : `{{${field}}}`).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `${tag}<w:r>${rPr}<w:t xml:space="preserve">${value}</w:t></w:r>`;
    });
    if (changed) files[path] = strToU8(xml);
  }
}

/** The marks the Word parts hold, from any part (page, header, footer). */
export function marksIn(files: Record<string, Uint8Array>): Set<string> {
  const out = new Set<string>();
  for (const path of textParts(files)) for (const m of textOf(strFromU8(files[path]!)).matchAll(MARK)) out.add(m[1]!.trim());
  return out;
}

/** Keeps only known fields and bookmark-like names. */
export function cleanMap(input: Record<string, string>): FieldMap {
  const out: FieldMap = {};
  for (const [k, v] of Object.entries(input)) if (/^[^<>"&]{1,80}$/.test(k) && (MEMO_FIELDS as readonly string[]).includes(v)) out[k] = v as MemoField;
  return out;
}

const LABELS: Record<'ar' | 'en', Record<MemoField | 'none', string>> = {
  en: { from: 'From', to: 'To', date: 'Date', reference: 'Reference', subject: 'Subject', author: 'Prepared by', designated: 'Attention of', body: 'Memo text', none: 'Not used' },
  ar: { from: 'من', to: 'إلى', date: 'التاريخ', reference: 'الرقم المرجعي', subject: 'الموضوع', author: 'إعداد', designated: 'عناية', body: 'نص المذكرة', none: 'غير مستخدم' },
};

/** ① to ⑳, then (21)… : the numbers the Studio's list shows beside each place. */
export const circled = (n: number) => (n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`);

/**
 * The template as the Studio shows it while mapping: each bookmark carries its number and the
 * field it holds (e.g. "① From"), highlighted; the one being looked at stands out.
 */
export function mappingPreview(template: Uint8Array, map: FieldMap, lang: 'ar' | 'en', focus?: string): Uint8Array {
  const files = unzipSync(template);
  const slots = templatePlaces(template).slots;
  const number = new Map(slots.map((s, i) => [s.name, i + 1]));
  const all = Object.fromEntries(slots.map((s) => [s.name, map[s.name] ?? 'none']));
  writeMarks(
    files,
    all,
    (name, field) => `${circled(number.get(name)!)} ${LABELS[lang][field as MemoField | 'none']}`,
    (name) =>
      name === focus
        ? '<w:b/><w:color w:val="FFFFFF"/><w:highlight w:val="darkBlue"/>'
        : map[name]
          ? '<w:color w:val="0B3D91"/><w:highlight w:val="cyan"/>'
          : '<w:color w:val="555555"/><w:highlight w:val="lightGray"/>',
  );
  return zipSync(files);
}
