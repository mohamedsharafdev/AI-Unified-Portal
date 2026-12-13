import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { blankMemo, keepPrintedDetails, letterheadMemo } from '../../src/modules/cts/cts-word.service';
import { renderDocx } from '../../src/platform/documents/docx';

const doc = (docx: Uint8Array) => strFromU8(unzipSync(docx)['word/document.xml']!);

describe('memo Word file', () => {
  const memo = blankMemo();

  it('starts with the details as placeholders, an empty body, and only the body editable in Word', () => {
    const xml = doc(memo);
    expect(xml).toContain('{{subject}}');
    expect(xml).not.toContain('اكتب نص المذكرة');
    expect(xml).not.toContain('السادة /');
    const start = xml.indexOf('<w:permStart');
    expect(start).toBeGreaterThan(xml.indexOf('{{subject}}'));
    expect(xml.indexOf('<w:permEnd')).toBeGreaterThan(start);
    expect(strFromU8(unzipSync(memo)['word/settings.xml']!)).toContain('<w:documentProtection w:edit="readOnly" w:enforcement="1"/>');
  });

  it('puts the placeholders back when Word saves the filled-in file, and keeps the body written in Word', () => {
    const opened = renderDocx(memo, { from: 'Sales', to: 'Finance', date: '13 December 2026', reference: 'SAL/2026/0001', subject: 'Laptops' });
    expect(doc(opened)).toContain('Laptops');
    const files = unzipSync(opened);
    const xml = strFromU8(files['word/document.xml']!);
    const end = xml.indexOf('<w:permEnd');
    files['word/document.xml'] = strToU8(xml.slice(0, end) + '<w:p><w:r><w:t>نص المذكرة</w:t></w:r></w:p>' + xml.slice(end));
    const saved = doc(keepPrintedDetails(memo, zipSync(files)));
    expect(saved).toContain('{{subject}}');
    expect(saved).not.toContain('Laptops');
    expect(saved).toContain('نص المذكرة');
  });

  it('keeps a file without the body range as it is', () => {
    const other = zipSync({ 'word/document.xml': strToU8('<w:document><w:body><w:p/></w:body></w:document>') });
    expect(keepPrintedDetails(memo, other)).toBe(other);
  });
});

describe('memo template with its own layout', () => {
  it('writes the memo where the template marks {{body}}, and keeps the rest read-only', () => {
    const tpl = zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'),
      'word/_rels/document.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'),
      'word/settings.xml': strToU8('<w:settings xmlns:w="w"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/></w:settings>'),
      'word/document.xml': strToU8(
        '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>To: {{to}}</w:t></w:r></w:p>' +
          '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r w:rsidR="1"><w:rPr><w:sz w:val="28"/></w:rPr><w:t>{{bo</w:t></w:r><w:r><w:t>dy}}</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Regards</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
      ),
    });
    const out = unzipSync(letterheadMemo(tpl));
    const xml = strFromU8(out['word/document.xml']!);
    expect(xml).not.toContain('{{bo');
    expect(xml).not.toContain('الموضوع');
    expect(xml).toMatch(/To: \{\{to\}\}<\/w:t><\/w:r><\/w:p><w:permStart[^>]*\/><w:p><w:pPr><w:jc w:val="both"\/><\/w:pPr><w:r><w:rPr><w:sz w:val="28"\/><\/w:rPr><\/w:r><\/w:p><w:permEnd[^>]*\/><w:p><w:r><w:t>Regards/);
    expect(strFromU8(out['word/settings.xml']!)).toBe(
      '<w:settings xmlns:w="w"><w:zoom w:percent="100"/><w:documentProtection w:edit="readOnly" w:enforcement="1"/><w:defaultTabStop w:val="720"/></w:settings>',
    );
  });
});
