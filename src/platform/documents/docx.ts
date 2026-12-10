import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

/**
 * A small Word (.docx) engine with no outside service and no macro support:
 *  - finds {{placeholders}} in the body, headers and footers (also when Word split them over
 *    several runs while the author typed),
 *  - replaces them with plain text (line breaks kept),
 *  - appends a signature table at the end of the body (name with signature, department with stamp,
 *    date and time), right to left for Arabic.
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
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : e === 'amp' ? '&' : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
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
    // Mark the spot; the value is put in after escaping.
    next[a] = next[a]!.replace('\uE000', `\uE001${encodeURIComponent(value)}\uE002`);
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
    const body = xmlEscape(next[i]!).replace(/\uE001([^\uE002]*)\uE002/g, (_, v: string) => runText(decodeURIComponent(v)));
    out += `<w:t xml:space="preserve">${body}</w:t>`;
  });
  return out + xml.slice(last);
}

export interface SignatureImage {
  data: Uint8Array;
  contentType: 'image/png' | 'image/jpeg';
}

export interface SignerRow {
  stage: string;
  name: string;
  department: string;
  date: string;
  time: string;
  signature?: SignatureImage | null;
  stamp?: SignatureImage | null;
}

export interface SignatureTable {
  rtl: boolean;
  title: string;
  /** Column titles: name, department, date, time. */
  columns: { name: string; department: string; date: string; time: string };
  /** Alt text for the images: signature, stamp. */
  alt: { signature: string; stamp: string };
  /** Show the signer's signature under the name and the department stamp under the department. */
  withImages: boolean;
  rows: SignerRow[];
  /** Shown in one row when nobody signed (e.g. a request approved without approvers). */
  empty: string;
}

/** Pixel size of a PNG or JPEG; null when the bytes are neither. */
export function imageSize(img: SignatureImage): { w: number; h: number } | null {
  const d = img.data;
  if (d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47) {
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    return { w: v.getUint32(16), h: v.getUint32(20) };
  }
  if (d[0] === 0xff && d[1] === 0xd8) {
    let i = 2;
    while (i + 9 < d.length) {
      if (d[i] !== 0xff) return null;
      const marker = d[i + 1]!;
      const len = (d[i + 2]! << 8) | d[i + 3]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: (d[i + 5]! << 8) | d[i + 6]!, w: (d[i + 7]! << 8) | d[i + 8]! };
      }
      i += 2 + len;
    }
  }
  return null;
}

const EMU_PER_PX = 9525;
const NS_WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

class Media {
  private n = 0;
  readonly rels: string[] = [];
  constructor(
    private readonly files: Files,
    private readonly prefix: string,
  ) {}

  /** Adds the image and returns its inline drawing, fitted in maxW x maxH pixels (96 dpi). */
  drawing(img: SignatureImage, maxW: number, maxH: number, alt: string): string {
    const size = imageSize(img);
    if (!size || !size.w || !size.h) return '';
    const scale = Math.min(maxW / size.w, maxH / size.h, 1);
    const cx = Math.max(1, Math.round(size.w * scale)) * EMU_PER_PX;
    const cy = Math.max(1, Math.round(size.h * scale)) * EMU_PER_PX;
    this.n += 1;
    const id = `${this.prefix}${this.n}`;
    const ext = img.contentType === 'image/png' ? 'png' : 'jpeg';
    this.files[`word/media/${id}.${ext}`] = img.data;
    this.rels.push(`<Relationship Id="${id}" Type="${REL_IMAGE}" Target="media/${id}.${ext}"/>`);
    const docPr = 9000 + this.n;
    return (
      `<w:r><w:drawing><wp:inline xmlns:wp="${NS_WP}" distT="0" distB="0" distL="0" distR="0">` +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docPr}" name="${id}" descr="${xmlEscape(alt)}"/>` +
      `<a:graphic xmlns:a="${NS_A}"><a:graphicData uri="${NS_PIC}"><pic:pic xmlns:pic="${NS_PIC}">` +
      `<pic:nvPicPr><pic:cNvPr id="${docPr}" name="${id}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip xmlns:r="${NS_R}" r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    );
  }
}

function signatureTableXml(t: SignatureTable, media: Media): string {
  const rtl = t.rtl;
  const pPr = (extra = '') => `<w:pPr>${rtl ? '<w:bidi/>' : ''}<w:spacing w:before="0" w:after="0"/>${extra}</w:pPr>`;
  const run = (s: string, bold = false, size = 18) =>
    `<w:r><w:rPr>${bold ? '<w:b/><w:bCs/>' : ''}${rtl ? '<w:rtl/>' : ''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${runText(s)}</w:t></w:r>`;
  type Col = { key: keyof SignatureTable['columns']; w: number };
  const cols: Col[] = [
    { key: 'name', w: 3200 },
    { key: 'department', w: 2800 },
    { key: 'date', w: 2200 },
    { key: 'time', w: 1400 },
  ];
  const cell = (w: number, content: string, head = false) =>
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="EEF3F2"/>' : ''}<w:vAlign w:val="center"/></w:tcPr>${content}</w:tc>`;
  const para = (inner: string, center = false) => `<w:p>${pPr(center ? '<w:jc w:val="center"/>' : '')}${inner}</w:p>`;
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="9AA7A5"/>`;
  const head =
    `<w:tr><w:trPr><w:tblHeader/></w:trPr>` +
    cols.map((c) => cell(c.w, para(run(t.columns[c.key], true), true), true)).join('') +
    `</w:tr>`;
  const rows = t.rows.length
    ? t.rows
        .map((r) => {
          const signature = t.withImages && r.signature ? para(media.drawing(r.signature, 130, 48, `${t.alt.signature}: ${r.name}`), true) : '';
          const stamp = t.withImages && r.stamp ? para(media.drawing(r.stamp, 64, 64, `${t.alt.stamp}: ${r.department}`), true) : '';
          const content: Record<Col['key'], string> = {
            name: para(run(r.name, true), true) + signature,
            department: para(run(r.department), true) + stamp,
            date: para(run(r.date), true),
            time: para(run(r.time), true),
          };
          return `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="760"/></w:trPr>${cols.map((c) => cell(c.w, content[c.key]!)).join('')}</w:tr>`;
        })
        .join('')
    : `<w:tr>${cell(
        cols.reduce((s, c) => s + c.w, 0),
        para(run(t.empty), true),
      ).replace('<w:tcPr>', `<w:tcPr><w:gridSpan w:val="${cols.length}"/>`)}</w:tr>`;
  const width = cols.reduce((s, c) => s + c.w, 0);
  return (
    `<w:p>${pPr('<w:keepNext/><w:spacing w:before="360" w:after="120"/>')}${run(t.title, true, 22)}</w:p>` +
    `<w:tbl><w:tblPr>${rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="${width}" w:type="dxa"/><w:jc w:val="center"/>` +
    `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${cols.map((c) => `<w:gridCol w:w="${c.w}"/>`).join('')}</w:tblGrid>${head}${rows}</w:tbl>` +
    `<w:p>${pPr()}</w:p>`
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

function ensureImageTypes(files: Files): void {
  let ct = strFromU8(files['[Content_Types].xml']!);
  for (const [ext, type] of [
    ['png', 'image/png'],
    ['jpeg', 'image/jpeg'],
  ]) {
    if (!new RegExp(`<Default[^>]*Extension="${ext}"`, 'i').test(ct)) ct = ct.replace('<Default ', `<Default Extension="${ext}" ContentType="${type}"/><Default `);
  }
  files['[Content_Types].xml'] = strToU8(ct);
}

function addRels(files: Files, rels: string[]): void {
  if (!rels.length) return;
  const name = 'word/_rels/document.xml.rels';
  const xml = files[name]
    ? strFromU8(files[name])
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  files[name] = strToU8(xml.replace('</Relationships>', `${rels.join('')}</Relationships>`));
}

/** Fills the template and (optionally) appends the signature table. Returns a new .docx. */
export function renderDocx(template: Uint8Array, values: Record<string, string>, table?: SignatureTable): Uint8Array {
  const files = open(template);
  for (const p of parts(files)) files[p] = strToU8(fill(strFromU8(files[p]!), values));
  if (table) {
    const media = new Media(files, 'rIdSig');
    const xml = strFromU8(files[MAIN]!);
    const at = bodyEnd(xml);
    files[MAIN] = strToU8(xml.slice(0, at) + signatureTableXml(table, media) + xml.slice(at));
    addRels(files, media.rels);
    if (media.rels.length) ensureImageTypes(files);
  }
  return zipSync(files, { level: 6 });
}

/** The template's language from its text, placeholders left out: Arabic when most letters are Arabic. */
export function detectLanguage(docx: Uint8Array): 'ar' | 'en' {
  const text = bodyText(docx).replace(PLACEHOLDER, '');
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
