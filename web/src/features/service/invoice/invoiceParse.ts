/**
 * Reading values off an invoice, without any outside service. Pure functions (no browser
 * APIs) so they are tested on their own; readInvoice.ts feeds them the QR code and the text.
 *
 * Order of trust: the ZATCA QR code (exact), then text found after the words the Studio
 * gave for a field (Arabic or English), then well-known patterns (a 15-digit VAT number).
 */

export type InvoicePart = 'seller' | 'vatNumber' | 'date' | 'total' | 'vat' | 'invoiceNumber' | 'label';
export type Source = 'qr' | 'text' | 'ocr';

export interface InvoiceTarget {
  key: string;
  /** The field's type: text, textarea, number or date. */
  type: string;
  read: InvoicePart;
  anchors?: string[];
}

export interface FilledValue {
  value: string | number;
  /** 0..1: 1 for the QR code; lower for recognised text. Below LOW_CONFIDENCE the field is highlighted. */
  confidence: number;
  source: Source;
}

export interface TextLine {
  text: string;
  /** 0..1 (1 for a PDF's own text). */
  confidence: number;
}

export const LOW_CONFIDENCE = 0.85;

/** The five values of a ZATCA (FATOORA) QR code: TLV records, base64. */
export interface ZatcaQr {
  seller: string;
  vatNumber: string;
  timestamp: string;
  total: string;
  vat: string;
}

export function decodeZatcaQr(payload: string): ZatcaQr | null {
  const clean = payload.trim();
  if (!/^[A-Za-z0-9+/=\s]+$/.test(clean)) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(clean.replace(/\s/g, '')), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const out: Record<number, string> = {};
  const utf8 = new TextDecoder('utf-8', { fatal: false });
  for (let i = 0; i + 2 <= bytes.length;) {
    const tag = bytes[i]!;
    const len = bytes[i + 1]!;
    if (i + 2 + len > bytes.length) return null;
    // Tags 1 to 5 are text; later tags (phase 2: hash, signature, key) are binary and not needed.
    if (tag >= 1 && tag <= 5) out[tag] = utf8.decode(bytes.subarray(i + 2, i + 2 + len));
    i += 2 + len;
  }
  if (!out[1] || !out[2] || !/^\d{15}$/.test(out[2])) return null;
  return { seller: out[1], vatNumber: out[2], timestamp: out[3] ?? '', total: out[4] ?? '', vat: out[5] ?? '' };
}

/** Words printed before each value on Saudi/Gulf invoices, most specific first. */
export const DEFAULT_ANCHORS: Record<Exclude<InvoicePart, 'label'>, string[]> = {
  seller: ['seller name', 'supplier name', 'vendor name', 'اسم البائع', 'اسم المورد', 'supplier', 'vendor', 'seller', 'المورد', 'البائع'],
  vatNumber: ['vat registration number', 'vat number', 'vat no', 'tax registration number', 'tax number', 'trn', 'رقم التسجيل الضريبي', 'الرقم الضريبي'],
  date: ['invoice issue date', 'invoice date', 'issue date', 'date of issue', 'تاريخ اصدار الفاتوره', 'تاريخ الفاتوره', 'تاريخ الاصدار', 'date', 'التاريخ'],
  total: [
    'total amount including vat',
    'total including vat',
    'total (incl. vat)',
    'total incl vat',
    'grand total',
    'total amount due',
    'amount due',
    'الاجمالي شامل الضريبه',
    'المبلغ الاجمالي',
    'الاجمالي المستحق',
    'الاجمالي',
    'total',
  ],
  vat: ['total vat', 'vat amount', 'vat total', 'مجموع ضريبه القيمه المضافه', 'ضريبه القيمه المضافه', 'مبلغ الضريبه', 'vat', 'الضريبه'],
  invoiceNumber: ['invoice number', 'invoice no', 'invoice #', 'inv no', 'bill number', 'رقم الفاتوره'],
};

/** Western digits, one kind of alef, ya and ta marbuta, no tatweel or marks, lower case: so "الإجمالي" finds "الاجمالي". */
export function normalize(s: string): string {
  return normalizeWithMap(s).text;
}

/** normalize(), plus where each character of the result came from in `s` (to cut the original text at the same place). */
function normalizeWithMap(s: string): { text: string; map: number[] } {
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const code = c.charCodeAt(0);
    let o: string;
    if (code >= 0x0660 && code <= 0x0669) o = String(code - 0x0660);
    else if (code >= 0x06f0 && code <= 0x06f9) o = String(code - 0x06f0);
    else if (code === 0x066b) o = '.';
    else if (code === 0x066c) o = ',';
    else if (code === 0x0622 || code === 0x0623 || code === 0x0625) o = 'ا';
    else if (code === 0x0649) o = 'ي';
    else if (code === 0x0629) o = 'ه';
    else if (code === 0x0640 || /\p{Mn}/u.test(c) || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e)) o = '';
    else o = c.toLowerCase();
    for (let k = 0; k < o.length; k++) map.push(i);
    text += o;
  }
  map.push(s.length);
  return { text, map };
}

const AMOUNT = /(?<![\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d%])|(?<![\d.,])\d+(?:\.\d+)?(?![\d.,%])/g;

/** The first amount in the text; percentages and long digit runs (VAT or account numbers) are not amounts. */
export function parseAmount(s: string): number | null {
  const n = normalize(s).replace(/\d+(?:\.\d+)?\s*%/g, ' ');
  for (const m of n.match(AMOUNT) ?? []) {
    if (m.replace(/\D/g, '').length >= 12) continue;
    const v = Number(m.replace(/,/g, ''));
    if (Number.isFinite(v)) return v;
  }
  return null;
}

/** A Gregorian date as yyyy-mm-dd, from 2024-03-05, 05/03/2024, 05-03-2024 or 05.03.2024 (day first). Hijri years are left alone. */
export function parseDate(s: string): string | null {
  const n = normalize(s);
  let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(n);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(n);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const VAT_NO = /(?<!\d)3\d{13}3(?!\d)/;

function parseFor(target: InvoiceTarget, raw: string): string | number | null {
  const s = raw.replace(/^[\s:：#.\-–—|]+|[\s:：|]+$/g, '').trim();
  if (!s) return null;
  if (target.type === 'number' || target.read === 'total' || target.read === 'vat') {
    const v = parseAmount(s);
    return v === null ? null : target.type === 'number' ? v : String(v);
  }
  if (target.type === 'date' || target.read === 'date') return parseDate(s);
  if (target.read === 'vatNumber') return VAT_NO.exec(normalize(s).replace(/\s/g, ''))?.[0] ?? null;
  if (target.read === 'invoiceNumber') return /[A-Za-z0-9][A-Za-z0-9\-/_.]{0,40}/.exec(normalize(s).toUpperCase())?.[0] ?? null;
  return s.slice(0, 200);
}

/** Words that, right after a generic anchor, mean it labels something else ("VAT number" is not the VAT amount). */
const NOT_AFTER: Partial<Record<InvoicePart, RegExp>> = {
  vat: /^\s*(?:number|no\b|reg|registration|id\b|#)/,
  total: /^\s*(?:before|excl|excluding|qty|quantity)/,
  date: /^\s*(?:of\s+supply|due)/,
};
const NUMERIC_LINE = /^[\s\d.,:\-/%]*(?:sar|aed|usd|ر\.?س|ريال|درهم)?[\s\d.,:\-/%]*$/;
const WORD = /[a-z0-9؀-ۿ]/;

/**
 * The value printed with the anchor words: after them on the same line, else before them
 * (an Arabic label with a Latin number may read in the other order), else on the next line.
 */
export function findByAnchors(target: InvoiceTarget, lines: TextLine[]): { value: string | number; confidence: number } | null {
  const anchors = [...(target.anchors ?? []), ...(target.read === 'label' ? [] : DEFAULT_ANCHORS[target.read])].map(normalize).filter(Boolean);
  const norm = lines.map((l) => normalizeWithMap(l.text));
  const numeric = target.type === 'number' || target.type === 'date' || ['total', 'vat', 'date', 'vatNumber'].includes(target.read);
  for (const a of anchors) {
    for (const [i, { text: line, map }] of norm.entries()) {
      const at = line.indexOf(a);
      if (at < 0) continue;
      // A word boundary on both ends, so "vat" does not match inside "private".
      const before = line[at - 1];
      const after = line[at + a.length];
      if ((before && WORD.test(before)) || (after && WORD.test(after))) continue;
      if (NOT_AFTER[target.read]?.test(line.slice(at + a.length))) continue;
      // Cut the original line at the same place, so the value keeps its own letters and case.
      const original = lines[i]!.text;
      const rest = original.slice(map[at + a.length]);
      const head = original.slice(0, map[at]);
      const next = lines[i + 1];
      // The line below counts only when it holds just the value (numbers, dates) or carries no label of its own.
      const nextOk = !!next && (numeric ? NUMERIC_LINE.test(normalize(next.text)) : !/[:：]/.test(next.text));
      for (const [cand, conf] of [
        [rest, lines[i]!.confidence],
        [head, lines[i]!.confidence * 0.9],
        [nextOk ? next.text : '', (next?.confidence ?? 0) * 0.85],
      ] as const) {
        const v = parseFor(target, cand);
        if (v !== null && v !== '') return { value: v, confidence: conf };
      }
    }
  }
  return null;
}

/** Fills targets from the QR code; returns the ones it could not fill. */
export function fromQr(qr: ZatcaQr, targets: InvoiceTarget[], out: Record<string, FilledValue>): InvoiceTarget[] {
  const rest: InvoiceTarget[] = [];
  for (const t of targets) {
    let v: string | number | null = null;
    if (t.read === 'seller') v = qr.seller;
    else if (t.read === 'vatNumber') v = qr.vatNumber;
    else if (t.read === 'date') v = t.type === 'date' ? parseDate(qr.timestamp) : qr.timestamp.slice(0, 10) || null;
    else if (t.read === 'total' || t.read === 'vat') {
      const n = Number(t.read === 'total' ? qr.total : qr.vat);
      v = Number.isFinite(n) && (t.read === 'total' ? qr.total : qr.vat) !== '' ? (t.type === 'number' ? n : String(n)) : null;
    }
    if (v === null || v === '') rest.push(t);
    else out[t.key] = { value: v, confidence: 1, source: 'qr' };
  }
  return rest;
}

/** Fills targets from lines of text (a PDF's own text or recognised text). */
export function fromText(lines: TextLine[], targets: InvoiceTarget[], source: Source, out: Record<string, FilledValue>): InvoiceTarget[] {
  const rest: InvoiceTarget[] = [];
  const whole = normalize(lines.map((l) => l.text).join('\n')).replace(/[ \t]/g, '');
  for (const t of targets) {
    const hit = findByAnchors(t, lines);
    if (hit) {
      out[t.key] = { value: hit.value, confidence: Math.min(1, hit.confidence) * (source === 'text' ? 0.97 : 0.92), source };
      continue;
    }
    // No label found: a VAT number still has a shape nothing else has.
    const vat = t.read === 'vatNumber' ? VAT_NO.exec(whole)?.[0] : undefined;
    if (vat) out[t.key] = { value: vat, confidence: source === 'text' ? 0.8 : 0.7, source };
    else rest.push(t);
  }
  return rest;
}
