import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { bodyText, DocxError, imageSize, minimalDocx, readPlaceholders, renderDocx, type SignatureTable } from '../../src/platform/documents/docx';

// 2x1 transparent PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAC0lEQVR42mNgAAIAAAUAAeImBZsAAAAASUVORK5CYII=', 'base64');

/** A document whose placeholder Word split over three runs while it was typed. */
function splitRunDocx(): Uint8Array {
  const files = unzipSync(minimalDocx(['x']));
  const xml = strFromU8(files['word/document.xml']!).replace(
    /<w:p><w:r><w:t xml:space="preserve">x<\/w:t><\/w:r><\/w:p>/,
    '<w:p><w:r><w:t>Dear {{</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>employee</w:t></w:r><w:r><w:t>_name}}, welcome.</w:t></w:r></w:p>',
  );
  files['word/document.xml'] = strToU8(xml);
  return zipSync(files);
}

const table = (rows: SignatureTable['rows'], rtl = false): SignatureTable => ({
  rtl,
  title: rtl ? 'التوقيعات' : 'Signatures',
  columns: { name: 'Name', department: 'Department', date: 'Date', time: 'Time' },
  alt: { signature: 'Signature', stamp: 'Stamp' },
  withImages: true,
  rows,
  empty: 'No signatures',
});

describe('docx engine', () => {
  it('finds placeholders in order, once each, including Arabic names and split runs', () => {
    expect(readPlaceholders(minimalDocx(['{{ name }} and {{amount}}', 'again {{name}}', 'عربي {{اسم_الموظف}}']))).toEqual(['name', 'amount', 'اسم_الموظف']);
    expect(readPlaceholders(splitRunDocx())).toEqual(['employee_name']);
  });

  it('fills values, escapes XML, keeps line breaks and empties unknown placeholders', () => {
    const out = renderDocx(minimalDocx(['To: {{name}} <{{email}}>', 'Note: {{note}}', '{{missing}}!']), {
      name: 'Layla & Co',
      email: 'l@x.ae',
      note: 'line one\nline two',
    });
    const xml = strFromU8(unzipSync(out)['word/document.xml']!);
    expect(xml).toContain('Layla &amp; Co');
    expect(xml).toContain('line one</w:t><w:br/><w:t xml:space="preserve">line two');
    expect(bodyText(out)).toContain('To: Layla & Co <l@x.ae>');
    expect(bodyText(out)).toContain('\n!\n');
  });

  it('fills a placeholder split over several runs, keeping the text around it', () => {
    const text = bodyText(renderDocx(splitRunDocx(), { employee_name: 'Omar' }));
    expect(text).toContain('Dear Omar, welcome.');
  });

  it('appends the signature table before the section properties, with images and relationships', () => {
    const out = renderDocx(minimalDocx(['Body']), {}, table([
      { stage: 'Manager', name: 'Omar Haddad', department: 'Sales', date: '10 Dec 2026', time: '09:15', signature: { data: PNG, contentType: 'image/png' }, stamp: { data: PNG, contentType: 'image/png' } },
      { stage: 'Finance', name: 'Sara Khalil', department: 'Finance', date: '10 Dec 2026', time: '10:00' },
    ]));
    const files = unzipSync(out);
    const xml = strFromU8(files['word/document.xml']!);
    expect(xml.indexOf('<w:tbl>')).toBeLessThan(xml.lastIndexOf('<w:sectPr'));
    expect(xml).toContain('Omar Haddad');
    expect(xml.match(/r:embed="rIdSig\d"/g)).toHaveLength(2);
    expect(Object.keys(files).filter((f) => f.startsWith('word/media/'))).toHaveLength(2);
    expect(strFromU8(files['word/_rels/document.xml.rels']!)).toContain('Target="media/rIdSig1.png"');
    expect(strFromU8(files['[Content_Types].xml']!)).toContain('Extension="png"');
    // Four columns only: name (with the signature), department (with the stamp), date, time.
    expect(xml.match(/<w:gridCol /g)).toHaveLength(4);
    expect(xml).not.toContain('Manager');
  });

  it('leaves the images out when the template turns them off', () => {
    const t = { ...table([{ stage: 'Manager', name: 'Omar Haddad', department: 'Sales', date: '10 Dec 2026', time: '09:15', signature: { data: PNG, contentType: 'image/png' } }]), withImages: false };
    const files = unzipSync(renderDocx(minimalDocx(['Body']), {}, t));
    expect(strFromU8(files['word/document.xml']!)).not.toContain('r:embed');
    expect(Object.keys(files).filter((f) => f.startsWith('word/media/'))).toHaveLength(0);
  });

  it('lays the table out right to left for Arabic and shows a row when nobody signed', () => {
    const xml = strFromU8(unzipSync(renderDocx(minimalDocx(['نص'], true), {}, table([], true)))['word/document.xml']!);
    expect(xml).toContain('<w:bidiVisual/>');
    expect(xml).toContain('التوقيعات');
    expect(xml).toContain('No signatures');
    expect(xml).toContain('<w:gridSpan w:val="4"/>');
  });

  it('refuses files that are not Word documents or carry macros', () => {
    expect(() => readPlaceholders(Buffer.from('not a zip'))).toThrow(DocxError);
    const files = unzipSync(minimalDocx(['x']));
    files['word/vbaProject.bin'] = new Uint8Array([1]);
    expect(() => readPlaceholders(zipSync(files))).toThrow(/macros/);
  });

  it('reads PNG and JPEG sizes', () => {
    expect(imageSize({ data: PNG, contentType: 'image/png' })).toEqual({ w: 2, h: 1 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0, 0, 0, 0, 0, 0, 0]);
    expect(imageSize({ data: jpeg, contentType: 'image/jpeg' })).toEqual({ w: 64, h: 32 });
  });
});
