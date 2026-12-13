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

  const xml = strFromU8(files[main]);
  const close = xml.lastIndexOf('</w:body>');
  if (close < 0) return docx;
  const sect = xml.lastIndexOf('<w:sectPr', close);
  const lastBlock = Math.max(xml.lastIndexOf('</w:p>', close), xml.lastIndexOf('</w:tbl>', close));
  const at = sect > lastBlock ? sect : close;
  files[main] = strToU8(xml.slice(0, at) + picture + xml.slice(at));
  return zipSync(files, { level: 6 });
}
