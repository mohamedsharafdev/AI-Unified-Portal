import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

/**
 * A small Word (.docx) engine with no outside service and no macro support:
 *  - finds {{placeholders}} in the body, headers and footers (also when Word split them over
 *    several runs while the author typed),
 *  - replaces them with plain text (line breaks kept),
 *  - appends a signature table at the end of the body (one row per approval: name, department,
 *    date and time), at the bottom of the last page, right to left for Arabic.
 * The document's own styles, fonts, headers, footers and page setup are left as they are.
 */

const MAIN = 'word/document.xml';
const PART = /^word\/(document|header\d*|footer\d*)\.xml$/;
/** Inside the braces: letters (Arabic too), digits, _ . - and spaces; at most 64 characters. */
const PLACEHOLDER = /\{\{\s*([\p{L}\p{N}_.\- ]{1,64}?)\s*\}\}/gu;
const MAX_UNZIPPED = 60 * 1024 * 1024;

export class DocxError extends Error {
  constructor(
    readonly code: 'docx_invalid' | 'docx_too_large' | 'docx_macro',
    message: string,
  ) {
    super(message);
  }
}

type Files = Record<string, Uint8Array>;

function open(docx: Uint8Array): Files {
  let files: Files;
  try {
    let total = 0;
    files = unzipSync(docx, {
      filter: (f) => {
        total += f.originalSize;
        if (total > MAX_UNZIPPED) throw new DocxError('docx_too_large', 'The Word file is too large once unpacked');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof DocxError) throw e;
    throw new DocxError('docx_invalid', 'This is not a Word (.docx) file');
  }
  if (!files[MAIN] || !files['[Content_Types].xml']) throw new DocxError('docx_invalid', 'This is not a Word (.docx) file');
  if (files['word/vbaProject.bin']) throw new DocxError('docx_macro', 'Files with macros are not accepted; save the template as .docx');
  return files;
}

const parts = (files: Files) =>
  Object.keys(files)
    .filter((n) => PART.test(n))
    .sort((a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : a.localeCompare(b)));

export const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlUnescape = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) =>
    e === 'lt'
      ? '<'
      : e === 'gt'
        ? '>'
        : e === 'quot'
          ? '"'
          : e === 'apos'
            ? "'"
            : e === 'amp'
              ? '&'
              : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
  );

interface TextNode {
  start: number;
  end: number;
  text: string;
}

/** The w:t text nodes of a part, with paragraph ends marked (a placeholder never spans paragraphs). */
function scan(xml: string): { nodes: TextNode[]; text: string; offsets: number[] } {
  const nodes: TextNode[] = [];
  const offsets: number[] = [];
  let text = '';
  const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[0] === '</w:p>') {
      text += '\n';
      continue;
    }
    offsets.push(text.length);
    const t = xmlUnescape(m[1]!);
    nodes.push({ start: m.index, end: m.index + m[0].length, text: t });
    text += t;
  }
  return { nodes, text, offsets };
}

/** Placeholder names in the template, in order of first appearance. */
export function readPlaceholders(docx: Uint8Array): string[] {
  const files = open(docx);
  const seen = new Set<string>();
  for (const p of parts(files)) {
    const { text } = scan(strFromU8(files[p]!));
    for (const m of text.matchAll(PLACEHOLDER)) seen.add(m[1]!.trim());
  }
  return [...seen];
}

/** Runs text: escaped, with line breaks as <w:br/>. */
const runText = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => xmlEscape(l))
    .join('</w:t><w:br/><w:t xml:space="preserve">');

/** Values the memo prints in bold, whatever the template's own run looks like (the subject). */
const BOLD_VALUES = new Set(['subject']);

/** A run's properties with bold added, in the schema's order (after the style and fonts, before the rest). */
function boldRPr(rPr: string): string {
  if (/<w:b\/>|<w:b /.test(rPr)) return rPr;
  if (!rPr) return '<w:rPr><w:b/><w:bCs/></w:rPr>';
  const lead = /^<w:rPr>(?:<w:rStyle\b[^>]*\/>)?(?:<w:rFonts\b[^>]*\/>)?/.exec(rPr)![0];
  return `${lead}<w:b/><w:bCs/>${rPr.slice(lead.length)}`;
}

function fill(xml: string, values: Record<string, string>): string {
  const { nodes, text, offsets } = scan(xml);
  if (!nodes.length) return xml;
  const next = nodes.map((n) => n.text);
  const nodeAt = (pos: number) => {
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const matches = [...text.matchAll(PLACEHOLDER)].filter((m) => !m[0].includes('\n'));
  // From the end, so earlier offsets stay valid.
  for (const m of matches.reverse()) {
    const from = m.index;
    const to = from + m[0].length;
    const a = nodeAt(from);
    const b = nodeAt(to - 1);
    const value = values[m[1]!.trim()] ?? '';
    const aText = next[a]!;
    const aOff = from - offsets[a]!;
    if (a === b) {
      next[a] = aText.slice(0, aOff) + '\uE000' + aText.slice(aOff + m[0].length);
    } else {
      next[a] = aText.slice(0, aOff) + '\uE000';
      for (let i = a + 1; i < b; i++) next[i] = '';
      next[b] = next[b]!.slice(to - offsets[b]!);
    }
    // Mark the spot (b: bold, n: as the template has it); the value is put in after escaping.
    next[a] = next[a]!.replace('\uE000', `\uE001${BOLD_VALUES.has(m[1]!.trim()) ? 'b' : 'n'}${encodeURIComponent(value)}\uE002`);
  }
  let out = '';
  let last = 0;
  nodes.forEach((n, i) => {
    out += xml.slice(last, n.start);
    last = n.end;
    if (next[i] === n.text) {
      out += xml.slice(n.start, n.end);
      return;
    }
    // The run this text sits in (its properties are kept by a bold value's own run).
    const runAt = Math.max(xml.lastIndexOf('<w:r>', n.start), xml.lastIndexOf('<w:r ', n.start));
    const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(xml.slice(runAt, n.start))?.[0] ?? '';
    const body = xmlEscape(next[i]!).replace(/\uE001([bn])([^\uE002]*)\uE002/g, (_, kind: string, v: string) => {
      const text = runText(decodeURIComponent(v));
      // A bold value is its own run, so the words around it keep the template's look.
      return kind === 'b' ? `</w:t></w:r><w:r>${boldRPr(rPr)}<w:t xml:space="preserve">${text}</w:t></w:r><w:r>${rPr}<w:t xml:space="preserve">` : text;
    });
    out += `<w:t xml:space="preserve">${body}</w:t>`;
  });
  return out + xml.slice(last);
}

export interface SignerRow {
  stage: string;
  name: string;
  department: string;
  date: string;
  time: string;
}

export interface SignatureTable {
  rtl: boolean;
  title: string;
  /** Column titles: name, department, and when they signed (date and time in one cell). */
  columns: { name: string; department: string; signedAt: string };
  rows: SignerRow[];
  /** Shown in one row when nobody signed (e.g. a request approved without approvers). */
  empty: string;
  /** Space kept under the table, above the page's foot (twips); the table sits on the page's bottom margin without it. */
  lift?: number;
}

const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function signatureTableXml(t: SignatureTable, fonts = ''): string {
  const rtl = t.rtl;
  const pPr = (extra = '') => `<w:pPr>${rtl ? '<w:bidi/>' : ''}<w:spacing w:before="0" w:after="0"/>${extra}</w:pPr>`;
  const run = (s: string, bold = false, size = 18) =>
    `<w:r><w:rPr>${fonts}${bold ? '<w:b/><w:bCs/>' : ''}${rtl ? '<w:rtl/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${runText(s)}</w:t></w:r>`;
  type Col = { key: keyof SignatureTable['columns']; w: number };
  const cols: Col[] = [
    { key: 'name', w: 3400 },
    { key: 'department', w: 3000 },
    { key: 'signedAt', w: 3200 },
  ];
  const cell = (w: number, content: string, head = false) =>
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="EEF3F2"/>' : ''}<w:vAlign w:val="center"/></w:tcPr>${content}</w:tc>`;
  const para = (inner: string, center = false) => `<w:p>${pPr(center ? '<w:jc w:val="center"/>' : '')}${inner}</w:p>`;
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="9AA7A5"/>`;
  const head = `<w:tr><w:trPr><w:tblHeader/></w:trPr>` + cols.map((c) => cell(c.w, para(run(t.columns[c.key], true), true), true)).join('') + `</w:tr>`;
  const rows = t.rows.length
    ? t.rows
        .map((r) => {
          const content: Record<Col['key'], string> = {
            name: para(run(r.name, true), true),
            department: para(run(r.department), true),
            signedAt: para(run(`${r.date}${rtl ? '، ' : ', '}${r.time}`), true),
          };
          return `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="440"/></w:trPr>${cols.map((c) => cell(c.w, content[c.key]!)).join('')}</w:tr>`;
        })
        .join('')
    : `<w:tr>${cell(
        cols.reduce((s, c) => s + c.w, 0),
        para(run(t.empty), true),
      ).replace('<w:tcPr>', `<w:tcPr><w:gridSpan w:val="${cols.length}"/>`)}</w:tr>`;
  const width = cols.reduce((s, c) => s + c.w, 0);
  // The title is the table's first row (no borders but the line under it), so title and table move together.
  const nil = ['top', 'left', 'right', 'start', 'end'].map((side) => `<w:${side} w:val="nil"/>`).join('');
  const title =
    `<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:gridSpan w:val="${cols.length}"/><w:tcBorders>${nil}</w:tcBorders></w:tcPr>` +
    `<w:p>${pPr()}${run(t.title, true, 22)}</w:p></w:tc></w:tr>`;
  // The space under the table: a last row with no borders but the line above it (the floating table keeps its place at the bottom).
  const open = ['left', 'right', 'start', 'end', 'bottom'].map((side) => `<w:${side} w:val="nil"/>`).join('');
  const spacer = t.lift
    ? `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${Math.round(t.lift)}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:gridSpan w:val="${cols.length}"/><w:tcBorders>${open}</w:tcBorders></w:tcPr>` +
      `<w:p>${pPr()}<w:r><w:rPr><w:sz w:val="2"/></w:rPr></w:r></w:p></w:tc></w:tr>`
    : '';
  // Floats at the bottom of the page, inside the page margins (so the margin is the space under it),
  // whatever the length of the text above; the text flows around it and never under it.
  const float =
    '<w:tblpPr w:leftFromText="0" w:rightFromText="0" w:topFromText="240" w:bottomFromText="0" ' +
    'w:vertAnchor="margin" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpYSpec="bottom"/><w:tblOverlap w:val="never"/>';
  return (
    `<w:tbl><w:tblPr>${float}${rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="${width}" w:type="dxa"/><w:jc w:val="center"/>` +
    `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${cols.map((c) => `<w:gridCol w:w="${c.w}"/>`).join('')}</w:tblGrid>${title}${head}${rows}${spacer}</w:tbl>` +
    // A floating table needs a paragraph after it; keep it tiny so it never adds a page.
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>`
  );
}

/** Where body content ends: before the body's own section properties, else before </w:body>. */
function bodyEnd(xml: string): number {
  const close = xml.lastIndexOf('</w:body>');
  if (close < 0) throw new DocxError('docx_invalid', 'The Word file has no document body');
  const sect = xml.lastIndexOf('<w:sectPr', close);
  const lastBlock = Math.max(xml.lastIndexOf('</w:p>', close), xml.lastIndexOf('</w:tbl>', close));
  return sect > lastBlock ? sect : close;
}

/** Fills the template and (optionally) appends the signature table. Returns a new .docx. */
export function renderDocx(template: Uint8Array, values: Record<string, string>, table?: SignatureTable): Uint8Array {
  const files = open(template);
  for (const p of parts(files)) files[p] = strToU8(fill(strFromU8(files[p]!), values));
  if (table) {
    const xml = strFromU8(files[MAIN]!);
    const at = bodyEnd(xml);
    // The table uses the letter's own font: the first font the body names, if any.
    const fonts = /<w:body>[\s\S]*?(<w:rFonts\b[^>]*\/>)/.exec(xml)?.[1] ?? '';
    files[MAIN] = strToU8(xml.slice(0, at) + signatureTableXml(table, fonts) + xml.slice(at));
  }
  return zipSync(files, { level: 6 });
}

/** The template's language from its text, placeholders left out: Arabic when most letters are Arabic (header and footer count when the page has no words). */
export function detectLanguage(docx: Uint8Array): 'ar' | 'en' {
  let text = bodyText(docx).replace(PLACEHOLDER, '');
  // A page with no words of its own (a letterhead whose text is in its header and footer): those decide.
  if (!/[\u0600-\u06FFA-Za-z]/.test(text)) {
    const files = open(docx);
    text = parts(files)
      .map((p) => scan(strFromU8(files[p]!)).text)
      .join('\n')
      .replace(PLACEHOLDER, '');
  }
  const ar = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return ar >= latin ? 'ar' : 'en';
}

/** The plain text of the body (tests and previews). */
export function bodyText(docx: Uint8Array): string {
  const files = open(docx);
  return scan(strFromU8(files[MAIN]!)).text;
}

/** A minimal valid .docx with the given paragraphs (tests and the Studio's starter template). */
export function minimalDocx(paragraphs: string[], rtl = false): Uint8Array {
  const p = (s: string) =>
    `<w:p>${rtl ? '<w:pPr><w:bidi/></w:pPr>' : ''}<w:r>${rtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}<w:t xml:space="preserve">${xmlEscape(s)}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>',
    ),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${NS_R}"><w:body>` +
        paragraphs.map(p).join('') +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>',
    ),
  });
}
