import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { bodyText, DocxError, minimalDocx, readPlaceholders, renderDocx, type SignatureTable } from '../../src/platform/documents/docx';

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
  title: rtl ? 'الاعتمادات' : 'Approvals',
  columns: { name: 'Name', department: 'Department', signedAt: 'Signed on' },
  rows,
  empty: 'No approvals',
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

  it('appends the approvals table at the bottom of the last page: name, department, and date with time in one cell', () => {
    const out = renderDocx(
      minimalDocx(['Body']),
      {},
      table([
        { stage: 'Manager', name: 'Omar Haddad', department: 'Sales', date: '10 Dec 2026', time: '09:15' },
        { stage: 'Finance', name: 'Sara Khalil', department: 'Finance', date: '10 Dec 2026', time: '10:00' },
      ]),
    );
    const xml = strFromU8(unzipSync(out)['word/document.xml']!);
    expect(xml.indexOf('<w:tbl>')).toBeLessThan(xml.lastIndexOf('<w:sectPr'));
    expect(xml).toContain('w:tblpYSpec="bottom"');
    expect(xml).toContain('Omar Haddad');
    expect(xml).toContain('10 Dec 2026, 09:15');
    expect(xml.match(/<w:gridCol /g)).toHaveLength(3);
    expect(xml).not.toContain('Manager');
    expect(xml).not.toContain('<w:drawing>');
  });

  it("uses the letter's own font in the table", () => {
    const files = unzipSync(minimalDocx(['Body']));
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml']!).replace('<w:r>', '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr>'),
    );
    const xml = strFromU8(
      unzipSync(renderDocx(zipSync(files), {}, table([{ stage: '', name: 'Omar', department: '', date: 'd', time: 't' }])))['word/document.xml']!,
    );
    expect(xml.match(/<w:rFonts w:ascii="Calibri"/g)!.length).toBeGreaterThan(3);
  });

  it('lays the table out right to left for Arabic and shows a row when nobody signed', () => {
    const xml = strFromU8(unzipSync(renderDocx(minimalDocx(['نص'], true), {}, table([], true)))['word/document.xml']!);
    expect(xml).toContain('<w:bidiVisual/>');
    expect(xml).toContain('الاعتمادات');
    expect(xml).toContain('No approvals');
    expect(xml).toContain('<w:gridSpan w:val="3"/>');
  });

  it('refuses files that are not Word documents or carry macros', () => {
    expect(() => readPlaceholders(Buffer.from('not a zip'))).toThrow(DocxError);
    const files = unzipSync(minimalDocx(['x']));
    files['word/vbaProject.bin'] = new Uint8Array([1]);
    expect(() => readPlaceholders(zipSync(files))).toThrow(/macros/);
  });

  it('prints the subject in bold, in its own run, keeping the words around it as the template has them', () => {
    const files = unzipSync(minimalDocx(['x']));
    const xml = strFromU8(files['word/document.xml']!).replace(
      /<w:p><w:r><w:t xml:space="preserve">x<\/w:t><\/w:r><\/w:p>/,
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">Subject: {{subject}} (end) {{from}}</w:t></w:r></w:p>',
    );
    files['word/document.xml'] = strToU8(xml);
    const out = strFromU8(unzipSync(renderDocx(zipSync(files), { subject: 'Budget & plan', from: 'Finance' }))['word/document.xml']!);
    // Bold run: fonts first, then bold, then the rest of the run's properties.
    expect(out).toContain('<w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:bCs/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">Budget &amp; plan</w:t></w:r>');
    // The label before it and the words after it are not bold; other values are not bold.
    expect(out).toContain('<w:t xml:space="preserve">Subject: </w:t></w:r><w:r><w:rPr><w:rFonts');
    expect(out).toContain('<w:t xml:space="preserve"> (end) Finance</w:t>');
    expect(bodyText(renderDocx(zipSync(files), { subject: 'Budget', from: 'F' }))).toContain('Subject: Budget (end) F');
  });
});
