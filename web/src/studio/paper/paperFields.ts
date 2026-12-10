import type { PageLine } from '../../features/ocr/pageReader';

/**
 * Turning the lines read from a photo of a paper form into form fields. A line is a field when it
 * looks like one on paper: a label followed by a colon, a writing line (____ or ....), or tick
 * boxes. The label is split into English and Arabic when both are written ("Reason / السبب").
 * The type is guessed from the label and what follows it (tick boxes become a choice, "From … To"
 * becomes two dates, "Reason" or "Notes" a long text, "Amount" a number). Signature and stamp
 * lines are skipped: the approval path replaces them.
 */

export interface PaperField {
  label: { en: string; ar: string };
  type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multiselect' | 'email' | 'user' | 'boolean';
  options?: { en: string; ar: string }[];
  /** How sure the reading is, 0 to 1 (the line's recognition confidence, lowered when the type is a guess). */
  confidence: number;
  /** Filled from the requester's profile instead of typed (their name, number, department, title, email). */
  prefill?: string;
  /** Where the line is on the photo, for the numbered boxes. */
  box?: PageLine['box'];
}

export interface PaperReading {
  /** The form's title (the first line that is not a field), when there is one. */
  title: { en: string; ar: string } | null;
  fields: PaperField[];
  /** Labels left out on purpose (signature, stamp, office use). */
  skipped: string[];
}

const BOX = /[☐□▢■▪◻◼❏❑⬜]|\[\s?\]|\(\s?\)/u;
/** What text recognition often makes of an empty tick box: 0, O, OJ, D, or a stray لا. */
const BOX_WORD = /^(?:[☐□▢■▪◻◼❏❑⬜]|\[\s?\]|\(\s?\)|[0oOD]J?|لا|ل)$/u;
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const BLANK = /(?:_{3,}|\.{4,}|…{2,}|-{4,})/;
const ARABIC = /[؀-ۿ]/;

const SKIP = /\b(signature|signed|stamp|seal|office use|for hr use|approved by)\b|توقيع|التوقيع|ختم|الختم|للاستخدام الرسمي|خاص بالإدارة/i;
const RANGE = /^(from|من)\b.*\b(to|إلى|الى|حتى)\b/i;
const DATE = /\b(date|day|dob|birth|from|to|start|end|until)\b|تاريخ|التاريخ|يوم|من تاريخ|إلى تاريخ|بداية|نهاية/i;
const LONG = /\b(reason|notes?|comments?|details?|description|justification|purpose|remarks|address)\b|السبب|سبب|ملاحظات|تفاصيل|وصف|مبررات|الغرض|العنوان/i;
const NUMBER = /\b(amount|number of|qty|quantity|count|days|total|cost|price|salary|no\. of)\b|المبلغ|مبلغ|عدد|الكمية|كمية|الإجمالي|التكلفة|السعر|الراتب|أيام/i;
const EMAIL = /\b(e-?mail)\b|البريد الإلكتروني|الايميل/i;
const PROFILE: [RegExp, string][] = [
  [/\b(employee|staff|full)? ?name\b|اسم الموظف|الاسم/i, 'requester.displayName'],
  [/\b(employee|staff) (no|number|id)\b|الرقم الوظيفي|رقم الموظف/i, 'requester.employeeId'],
  [/\bdepartment\b|الإدارة|القسم/i, 'requester.department'],
  [/\b(job title|position|designation)\b|المسمى الوظيفي|الوظيفة/i, 'requester.jobTitle'],
];
const PERSON = /\b(manager|supervisor|colleague|replacement|cover person)\b|المدير|المشرف|البديل|الموظف البديل/i;

/** "Reason / السبب" → both languages; a single language fills its side only. */
export function splitLabel(raw: string): { en: string; ar: string } {
  const text = raw
    .replace(/[:：]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = text
    .split(/\s*[/|]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  const ar = parts.filter((p) => ARABIC.test(p)).join(' ');
  const en = parts.filter((p) => !ARABIC.test(p)).join(' ');
  return { en: tidy(en), ar: tidy(ar) };
}

const tidy = (s: string) => s.replace(/[:：*]+$/g, '').trim();

/**
 * A line's text in reading order. Recognition keeps Arabic in logical order, but a Latin line with a
 * misread tick box (read as an Arabic letter) can come back shuffled; such a line is rebuilt from its
 * words, left to right. Direction marks are dropped.
 */
export function lineText(line: PageLine): string {
  const words = (line.words ?? []).map((w) => ({ text: w.text.replace(BIDI, '').trim(), x: w.x })).filter((w) => w.text);
  const realArabic = words.some((w) => ARABIC.test(w.text) && !BOX_WORD.test(w.text) && w.text.replace(/[^\u0600-\u06FF]/g, '').length >= 3);
  const text =
    words.length > 1 && !realArabic
      ? [...words]
          .sort((a, b) => a.x - b.x)
          .map((w) => w.text)
          .join(' ')
      : line.text;
  return text.replace(BIDI, '').replace(/\s+/g, ' ').trim();
}

/** Tick boxes in the words after a label (glyphs, or what recognition made of them). */
function boxOptions(after: string): string[] | null {
  const words = after.replace(BLANK, ' ').split(/\s+/).filter(Boolean);
  const boxes = words.filter((w) => BOX_WORD.test(w) || BOX.test(w)).length;
  if (boxes < 2 && !BOX.test(after)) return null;
  const out: string[] = [];
  let cur: string[] = [];
  for (const w of words) {
    if (BOX_WORD.test(w) || BOX.test(w)) {
      if (cur.length) out.push(cur.join(' '));
      cur = [];
    } else cur.push(w);
  }
  if (cur.length) out.push(cur.join(' '));
  return out.filter((o) => o.length < 40);
}

/** The lines of one page, top to bottom, as a title and fields. */
export function fieldsFromLines(lines: PageLine[]): PaperReading {
  const fields: PaperField[] = [];
  const skipped: string[] = [];
  let title: PaperReading['title'] = null;

  for (const line of lines) {
    const text = lineText(line);
    if (text.length < 2) continue;
    const hasColon = /[:：]/.test(text);
    const hasBlank = BLANK.test(text);
    const hasBoxes = BOX.test(text);
    const isRange = RANGE.test(text.replace(BLANK, ' '));
    const isField = hasColon || hasBlank || hasBoxes || isRange;

    if (!isField) {
      // The first plain line is the title; later plain lines are instructions.
      if (!title && fields.length === 0) title = splitLabel(text);
      continue;
    }
    // The label is what comes before the colon, the writing line or the first tick box. A colon read at
    // the very start or end (a right-to-left label) belongs to the whole line.
    const edgeColon = /^[:：]|[:：]$/.test(text.replace(BLANK, '').trim());
    const body = edgeColon ? text.replace(/[:：]/g, ' ').replace(/\s+/g, ' ').trim() : text;
    const cuts = [edgeColon ? -1 : body.search(/[:：]/), body.search(BLANK), body.search(BOX)].filter((i) => i >= 0);
    const cut = cuts.length ? Math.min(...cuts) : body.length;
    const labelText = body.slice(0, cut).trim();
    const after = body.slice(cut).replace(/^[:：]\s*/, '');
    if (!labelText) continue;
    if (SKIP.test(labelText)) {
      skipped.push(labelText);
      continue;
    }

    const label = splitLabel(labelText);
    const conf = Math.max(0, Math.min(1, line.confidence));
    // "From ____ To ____": two dates.
    if (isRange) {
      const ar = ARABIC.test(text);
      fields.push({ label: { en: 'From', ar: ar ? 'من' : '' }, type: 'date', confidence: conf, box: line.box });
      fields.push({ label: { en: 'To', ar: ar ? 'إلى' : '' }, type: 'date', confidence: conf, box: line.box });
      continue;
    }
    const opts = boxOptions(after);
    if (opts) {
      if (opts.length >= 2) {
        fields.push({ label, type: 'select', options: opts.map((o) => splitLabel(o)), confidence: conf, box: line.box });
        continue;
      }
      fields.push({ label, type: 'boolean', confidence: conf * 0.9, box: line.box });
      continue;
    }
    const l = `${label.en} ${label.ar}`;
    const type: PaperField['type'] = EMAIL.test(l)
      ? 'email'
      : DATE.test(l)
        ? 'date'
        : NUMBER.test(l)
          ? 'number'
          : LONG.test(l)
            ? 'textarea'
            : PERSON.test(l)
              ? 'user'
              : 'text';
    const prefill = type === 'text' || type === 'email' ? (type === 'email' ? 'requester.email' : PROFILE.find(([re]) => re.test(l))?.[1]) : undefined;
    // A plain text guess is less certain than one with a clear signal.
    fields.push({ label, type, confidence: type === 'text' && !prefill ? conf * 0.95 : conf, box: line.box, ...(prefill ? { prefill } : {}) });
  }
  return { title, fields: dedupe(fields), skipped };
}

/** The same label read twice (a photo with a fold) is one field. */
function dedupe(fields: PaperField[]): PaperField[] {
  const seen = new Set<string>();
  return fields.filter((f) => {
    const k = `${f.label.en.toLowerCase()}|${f.label.ar}|${f.type}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
