import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import QRCode from 'qrcode';

/** The address a memo's QR code opens: the public verification page. */
export const verifyUrl = (base: string, code: string): string => `${base.replace(/\/+$/, '')}/verify/${code}`;

/** A QR code for the address, as PNG (error correction M: survives a creased or stamped print). */
export function qrPng(url: string): Promise<Buffer> {
  return QRCode.toBuffer(url, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: 360 });
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const FOOTER_REL = 'rIdCtsFooter';
const QR_REL = 'rIdCtsVerifyQr';
const QR_SIZE = 504_000; // 1.4 cm in EMU
const MIN_FOOTER = 1_000; // twips the footer line takes (the QR code and a little air)
const TABLE_AIR = 500; // twips between the approvals table and the footer line
const GREY = '8A94A6';
const emptyRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PKG}"></Relationships>`;

export interface MemoFooter {
  /** "Prepared by: name · department", in the memo's language. */
  preparedBy: string;
  /** Once sent: the verification QR code and a short caption under it. */
  qr?: { png: Buffer; caption: string };
}

/**
 * The foot of the memo's page, under the approvals table (which sits at the bottom of the page):
 * the preparer in small grey type at the start of the line and, once sent, a small verification
 * QR code at its end. The preparer is not a signatory, so not in the table. Goes into the
 * memo's own page footer (or a new one when it has none), on the memo's own copy of the Word
 * file, so the file the author edits never carries it.
 */
export function withMemoFooter(docx: Uint8Array, foot: MemoFooter, rtl: boolean): Uint8Array {
  const files = unzipSync(docx);
  const main = 'word/document.xml';
  const relsPath = 'word/_rels/document.xml.rels';
  const types = '[Content_Types].xml';
  if (!files[main] || !files[types]) return docx;
  const xml = strFromU8(files[main]);
  const sectAt = xml.lastIndexOf('<w:sectPr');
  if (sectAt < 0) return docx;
  const rels = files[relsPath] ? strFromU8(files[relsPath]) : emptyRels;

  // The memo's own default footer, or a new one.
  const ref = /<w:footerReference\b[^>]*w:type="default"[^>]*>/.exec(xml.slice(sectAt))?.[0];
  const rid = ref && /r:id="([^"]+)"/.exec(ref)?.[1];
  const target = rid && new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`).exec(rels)?.[0];
  const part =
    target &&
    /Target="([^"]+)"/
      .exec(target)?.[1]
      ?.replace(/^\/?word\//, '')
      .replace(/^\//, '');
  let footer = part && files[`word/${part}`] ? `word/${part}` : null;
  if (!footer) {
    footer = 'word/cts-footer.xml';
    files[footer] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W}"></w:ftr>`);
    files[relsPath] = strToU8(
      rels.replace('</Relationships>', `<Relationship Id="${FOOTER_REL}" Type="${R}/footer" Target="cts-footer.xml"/></Relationships>`),
    );
    files[types] = strToU8(
      strFromU8(files[types]).replace(
        '</Types>',
        '<Override PartName="/word/cts-footer.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>',
      ),
    );
    // References come first in the page settings.
    const reference = `<w:footerReference xmlns:r="${R}" w:type="default" r:id="${FOOTER_REL}"/>`;
    const tagEnd = xml.indexOf('>', sectAt);
    files[main] = strToU8(
      xml[tagEnd - 1] === '/'
        ? `${xml.slice(0, tagEnd - 1)}>${reference}</w:sectPr>${xml.slice(tagEnd + 1)}`
        : xml.slice(0, tagEnd + 1) + reference + xml.slice(tagEnd + 1),
    );
  }

  if (foot.qr) {
    files['word/media/cts-verify-qr.png'] = new Uint8Array(foot.qr.png);
    const footerRels = footer.replace(/^word\//, 'word/_rels/') + '.rels';
    const fr = files[footerRels] ? strFromU8(files[footerRels]) : emptyRels;
    if (!fr.includes(QR_REL)) {
      files[footerRels] = strToU8(
        fr.replace('</Relationships>', `<Relationship Id="${QR_REL}" Type="${R}/image" Target="media/cts-verify-qr.png"/></Relationships>`),
      );
    }
    const ct = strFromU8(files[types]);
    if (!/Extension="png"/i.test(ct)) files[types] = strToU8(ct.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>'));
  }

  // One line: the preparer at the start, the QR code at the end (in a right-to-left memo, "right" is its end).
  const bidi = rtl ? '<w:bidi/>' : '';
  const text = (s: string, size: number) =>
    `<w:r><w:rPr>${rtl ? '<w:rtl/>' : ''}<w:color w:val="${GREY}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${esc(s)}</w:t></w:r>`;
  const p = (runs: string, end = false) => `<w:p><w:pPr>${bidi}<w:spacing w:before="0" w:after="0"/>${end ? '<w:jc w:val="right"/>' : ''}</w:pPr>${runs}</w:p>`;
  const picture = (caption: string) =>
    `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${QR_SIZE}" cy="${QR_SIZE}"/><wp:docPr id="9101" name="Verification QR code" descr="${esc(caption)}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="9101" name="cts-verify-qr.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip xmlns:r="${R}" r:embed="${QR_REL}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${QR_SIZE}" cy="${QR_SIZE}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const cell = (content: string) => `<w:tc><w:tcPr><w:tcW w:w="2500" w:type="pct"/><w:vAlign w:val="bottom"/></w:tcPr>${content}</w:tc>`;
  const none = '<w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/>';
  const line =
    `<w:tbl><w:tblPr>${rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${none}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="4819"/><w:gridCol w:w="4819"/></w:tblGrid><w:tr>` +
    cell(p(text(foot.preparedBy, 16))) +
    cell(foot.qr ? p(`${text(`${foot.qr.caption} `, 12)}${picture(foot.qr.caption)}`, true) : p('')) +
    `</w:tr></w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>`;
  // Room for the line under the approvals table, and some air above it: the page's bottom margin holds the footer.
  {
    const doc = strFromU8(files[main]!);
    const at = doc.lastIndexOf('<w:pgMar');
    const tag = at >= 0 ? doc.slice(at, doc.indexOf('>', at) + 1) : '';
    const bottom = Number(/w:bottom="(\d+)"/.exec(tag)?.[1] ?? 0);
    const distance = Number(/w:footer="(\d+)"/.exec(tag)?.[1] ?? 0);
    const needed = distance + (foot.qr ? MIN_FOOTER : 300) + TABLE_AIR;
    if (tag && bottom < needed) files[main] = strToU8(doc.slice(0, at) + tag.replace(/w:bottom="\d+"/, `w:bottom="${needed}"`) + doc.slice(at + tag.length));
  }
  const ftr = strFromU8(files[footer]!);
  const end = ftr.lastIndexOf('</w:ftr>');
  if (end < 0) return docx;
  files[footer] = strToU8(ftr.slice(0, end) + line + ftr.slice(end));
  return zipSync(files, { level: 6 });
}
