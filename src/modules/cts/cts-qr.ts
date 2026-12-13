import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import QRCode from 'qrcode';

/** The address a memo's QR code opens: the public verification page. */
export const verifyUrl = (base: string, code: string): string => `${base.replace(/\/+$/, '')}/verify/${code}`;

/** A QR code for the address, as PNG (error correction M: survives a creased or stamped print). */
export function qrPng(url: string): Promise<Buffer> {
  return QRCode.toBuffer(url, { type: 'png', errorCorrectionLevel: 'M', margin: 1, width: 360 });
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const REL_ID = 'rIdCtsVerifyQr';
const SIZE = 864_000; // 2.4 cm in EMU

/**
 * Adds the verification QR code at the end of the memo, with a caption (what it is, in the
 * memo's language) and the address under it. Done on the memo's own copy of the
 * Word file, so the Word file the author edits never carries it.
 */
export function withVerifyQr(docx: Uint8Array, png: Buffer, caption: string, url: string, rtl: boolean): Uint8Array {
  const files = unzipSync(docx);
  const main = 'word/document.xml';
  const relsPath = 'word/_rels/document.xml.rels';
  const types = '[Content_Types].xml';
  if (!files[main] || !files[types]) return docx;
  files['word/media/cts-verify-qr.png'] = new Uint8Array(png);

  const rels = files[relsPath]
    ? strFromU8(files[relsPath])
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  if (!rels.includes(REL_ID)) {
    files[relsPath] = strToU8(
      rels.replace(
        '</Relationships>',
        `<Relationship Id="${REL_ID}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/cts-verify-qr.png"/></Relationships>`,
      ),
    );
  }
  const ct = strFromU8(files[types]);
  if (!/Extension="png"/i.test(ct)) files[types] = strToU8(ct.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>'));

  const bidi = rtl ? '<w:bidi/>' : '';
  const rtlRun = rtl ? '<w:rtl/>' : '';
  // The caption in the memo's language, then the address on its own line (left to right).
  const line = (text: string, run: string) =>
    `<w:p><w:pPr>${bidi}<w:spacing w:before="0" w:after="0"/><w:jc w:val="right"/></w:pPr><w:r><w:rPr>${run}<w:color w:val="6B7280"/><w:sz w:val="14"/><w:szCs w:val="14"/></w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
  const picture =
    `<w:p><w:pPr>${bidi}<w:spacing w:before="240" w:after="0"/><w:jc w:val="right"/></w:pPr><w:r><w:drawing>` +
    `<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${SIZE}" cy="${SIZE}"/><wp:docPr id="9101" name="Verification QR code" descr="${esc(caption)}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="9101" name="cts-verify-qr.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${REL_ID}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${SIZE}" cy="${SIZE}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>` +
    line(caption, rtlRun) +
    line(url, '');

  files[main] = strToU8(appendToBody(strFromU8(files[main]), picture));
  return zipSync(files, { level: 6 });
}

/** Puts blocks at the end of the body: after the last paragraph or table, before the page settings. */
function appendToBody(xml: string, blocks: string): string {
  const close = xml.lastIndexOf('</w:body>');
  if (close < 0) return xml;
  const sect = xml.lastIndexOf('<w:sectPr', close);
  const lastBlock = Math.max(xml.lastIndexOf('</w:p>', close), xml.lastIndexOf('</w:tbl>', close));
  const at = sect > lastBlock ? sect : close;
  return xml.slice(0, at) + blocks + xml.slice(at);
}

const FOOTER_REL = 'rIdCtsPreparedBy';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * The preparer at the foot of the page, under the approvals table (which sits at the bottom of
 * the page), in small grey type: the preparer is not a signatory, so not in the table. Goes into
 * the memo's own page footer, or a new one when it has none.
 */
export function withPreparedBy(docx: Uint8Array, text: string, rtl: boolean): Uint8Array {
  const files = unzipSync(docx);
  const main = 'word/document.xml';
  const relsPath = 'word/_rels/document.xml.rels';
  const types = '[Content_Types].xml';
  if (!files[main] || !files[types]) return docx;
  const para =
    `<w:p><w:pPr>${rtl ? '<w:bidi/>' : ''}<w:spacing w:before="60" w:after="0"/></w:pPr>` +
    `<w:r><w:rPr>${rtl ? '<w:rtl/>' : ''}<w:color w:val="8A94A6"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
  const xml = strFromU8(files[main]);
  const sectAt = xml.lastIndexOf('<w:sectPr');
  if (sectAt < 0) return docx;
  const rels = files[relsPath]
    ? strFromU8(files[relsPath])
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

  // The memo's own footer: add the line at its end.
  const ref = /<w:footerReference\b[^>]*w:type="default"[^>]*>/.exec(xml.slice(sectAt))?.[0];
  const rid = ref && /r:id="([^"]+)"/.exec(ref)?.[1];
  const target = rid && new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`).exec(rels)?.[0];
  const part = target && /Target="([^"]+)"/.exec(target)?.[1];
  const path = part && `word/${part.replace(/^\/?word\//, '').replace(/^\//, '')}`;
  if (path && files[path]) {
    const ftr = strFromU8(files[path]);
    const end = ftr.lastIndexOf('</w:ftr>');
    if (end < 0) return docx;
    files[path] = strToU8(ftr.slice(0, end) + para + ftr.slice(end));
    return zipSync(files, { level: 6 });
  }

  // None: a footer of its own.
  files['word/cts-prepared-by.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W}">${para}</w:ftr>`);
  files[relsPath] = strToU8(
    rels.replace('</Relationships>', `<Relationship Id="${FOOTER_REL}" Type="${R}/footer" Target="cts-prepared-by.xml"/></Relationships>`),
  );
  const ct = strFromU8(files[types]);
  files[types] = strToU8(
    ct.replace(
      '</Types>',
      '<Override PartName="/word/cts-prepared-by.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>',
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
  return zipSync(files, { level: 6 });
}
