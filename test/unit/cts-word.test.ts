import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { blankMemo, keepPrintedDetails, letterheadMemo } from '../../src/modules/cts/cts-word.service';
import { oneSignatureEach } from '../../src/modules/cts/cts-signatures';
import { mappingPreview, suggestedMap, templatePlaces, writeMarks } from '../../src/modules/cts/cts-template-map';
import { detectLanguage, renderDocx } from '../../src/platform/documents/docx';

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
    const opened = renderDocx(memo, {
      from: 'Sales',
      to: 'Finance',
      date: '13 December 2026',
      reference: 'SAL/2026/0001',
      subject: 'Laptops',
    });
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
    const other = zipSync({
      'word/document.xml': strToU8('<w:document><w:body><w:p/></w:body></w:document>'),
    });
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
    expect(xml).toMatch(
      /To: \{\{to\}\}<\/w:t><\/w:r><\/w:p><w:permStart[^>]*\/><w:p><w:pPr><w:jc w:val="both"\/><\/w:pPr><w:r><w:rPr><w:sz w:val="28"\/><\/w:rPr><\/w:r><\/w:p><w:permEnd[^>]*\/><w:p><w:r><w:t>Regards/,
    );
    expect(strFromU8(out['word/settings.xml']!)).toBe(
      '<w:settings xmlns:w="w"><w:zoom w:percent="100"/><w:documentProtection w:edit="readOnly" w:enforcement="1"/><w:defaultTabStop w:val="720"/></w:settings>',
    );
  });
});

describe('memo template with Word bookmarks (field mapping)', () => {
  // Like the organisations' own templates: the details in a header table, values at bookmarks after their labels.
  const header =
    '<w:hdr xmlns:w="w"><w:tbl><w:tr>' +
    '<w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>From:</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:pPr><w:rPr><w:rFonts w:ascii="Dubai"/></w:rPr></w:pPr><w:bookmarkStart w:id="2" w:name="DocumentSender"/><w:bookmarkEnd w:id="2"/></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>To:</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:bookmarkStart w:id="3" w:name="DocumentRecepient"/><w:bookmarkEnd w:id="3"/></w:p></w:tc>' +
    '</w:tr></w:tbl><w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">Subject: </w:t></w:r><w:bookmarkStart w:id="6" w:name="DocumentSubject"/><w:bookmarkEnd w:id="6"/></w:p>' +
    '<w:p><w:bookmarkStart w:id="0" w:name="_GoBack"/><w:bookmarkEnd w:id="0"/></w:p></w:hdr>';
  const tpl = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'),
    'word/_rels/document.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'),
    'word/settings.xml': strToU8('<w:settings xmlns:w="w"><w:zoom w:percent="100"/></w:settings>'),
    'word/header1.xml': strToU8(header),
    'word/footer1.xml': strToU8(
      '<w:ftr xmlns:w="w"><w:p><w:r><w:t xml:space="preserve">Prepared By: </w:t></w:r><w:bookmarkStart w:id="7" w:name="Creator"/><w:bookmarkEnd w:id="7"/></w:p></w:ftr>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="w"><w:body><w:p/><w:p><w:bookmarkStart w:id="1" w:name="dynamicSignaturesTable"/><w:bookmarkEnd w:id="1"/></w:p><w:sectPr/></w:body></w:document>',
    ),
  });

  it('lists the bookmarks in reading order, with their labels and likely fields', () => {
    expect(templatePlaces(tpl)).toEqual({
      marks: [],
      slots: [
        {
          name: 'DocumentSender',
          part: 'header',
          label: 'From:',
          suggested: 'from',
        },
        {
          name: 'DocumentRecepient',
          part: 'header',
          label: 'To:',
          suggested: 'to',
        },
        {
          name: 'DocumentSubject',
          part: 'header',
          label: 'Subject:',
          suggested: 'subject',
        },
        {
          name: 'dynamicSignaturesTable',
          part: 'body',
          label: '',
          suggested: null,
        },
        {
          name: 'Creator',
          part: 'footer',
          label: 'Prepared By:',
          suggested: 'author',
        },
      ],
    });
    expect(suggestedMap(tpl)).toEqual({
      DocumentSender: 'from',
      DocumentRecepient: 'to',
      DocumentSubject: 'subject',
      Creator: 'author',
    });
  });

  it('writes the mapped fields into their bookmarks, adds no details block, and makes the page the body', () => {
    const memo = letterheadMemo(tpl, {
      DocumentSender: 'from',
      DocumentSubject: 'subject',
      Creator: 'author',
    });
    const out = unzipSync(memo);
    const head = strFromU8(out['word/header1.xml']!);
    // In the formatting around it: the paragraph's own font, or the label's run before it.
    expect(head).toContain('w:name="DocumentSender"/><w:r><w:rPr><w:rFonts w:ascii="Dubai"/></w:rPr><w:t xml:space="preserve">{{from}}</w:t></w:r>');
    expect(head).toContain('w:name="DocumentSubject"/><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">{{subject}}</w:t></w:r>');
    // Not mapped: left empty.
    expect(head).not.toContain('{{to}}');
    expect(strFromU8(out['word/footer1.xml']!)).toContain('{{author}}');
    const xml = doc(memo);
    expect(xml).not.toContain('{{from}}');
    expect(xml).toMatch(/<w:body><w:permStart w:id="7301"[^>]*\/><w:p\/><w:p>[\s\S]*<\/w:p><w:permEnd w:id="7301"\/><w:sectPr\/>/);
    expect(strFromU8(out['word/settings.xml']!)).toContain('w:documentProtection');
    expect(detectLanguage(memo)).toBe('en');
    const filled = unzipSync(renderDocx(memo, { from: 'Finance', subject: 'Budget', author: 'Omar' }));
    expect(strFromU8(filled['word/header1.xml']!)).toContain('>Finance<');
  });

  it("uses the template's own editable range as the body, and drops the empty lines after it", () => {
    const own = unzipSync(tpl);
    own['word/document.xml'] = strToU8(
      '<w:document xmlns:w="w"><w:body><w:p><w:pPr/><w:permStart w:id="0" w:edGrp="everyone"/></w:p><w:p/><w:permEnd w:id="0"/>' +
        '<w:p><w:pPr/></w:p><w:p></w:p><w:p><w:bookmarkStart w:id="1" w:name="dynamicSignaturesTable"/><w:bookmarkEnd w:id="1"/></w:p><w:p><w:pPr/></w:p><w:sectPr/></w:body></w:document>',
    );
    const xml = doc(letterheadMemo(zipSync(own), { DocumentSender: 'from' }));
    expect(xml).toBe(
      '<w:document xmlns:w="w"><w:body><w:p><w:pPr/><w:permStart w:id="7301" w:edGrp="everyone"/></w:p><w:p/><w:permEnd w:id="7301"/>' +
        '<w:p><w:bookmarkStart w:id="1" w:name="dynamicSignaturesTable"/><w:bookmarkEnd w:id="1"/></w:p><w:p><w:pPr/></w:p><w:sectPr/></w:body></w:document>',
    );
  });

  it('puts the header back with its marks when Word saves it filled in', () => {
    const stored = letterheadMemo(tpl, suggestedMap(tpl));
    const saved = renderDocx(stored, {
      from: 'Finance',
      to: 'HR',
      subject: 'Budget',
      author: 'Omar',
    });
    const kept = unzipSync(keepPrintedDetails(stored, saved));
    expect(strFromU8(kept['word/header1.xml']!)).toContain('{{from}}');
    expect(strFromU8(kept['word/footer1.xml']!)).toContain('{{author}}');
  });

  it('shows each bookmark numbered with its field for the Studio preview', () => {
    const head = strFromU8(unzipSync(mappingPreview(tpl, { DocumentSender: 'from' }, 'en', 'DocumentSender'))['word/header1.xml']!);
    expect(head).toContain('① From');
    expect(head).toContain('② Not used');
    expect(head).toContain('w:highlight w:val="darkBlue"');
  });
});

describe('footer row with the preparer', () => {
  it('moves the value beside its label into the empty cell, centres the row, and keeps short texts on one line', () => {
    const rPr = '<w:rPr><w:sz w:val="16"/></w:rPr>';
    const cell = (w: number, inner: string) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr><w:p><w:pPr>${rPr}</w:pPr>${inner}</w:p></w:tc>`;
    const footer =
      '<w:ftr xmlns:w="w"><w:tbl><w:tblGrid><w:gridCol w:w="1255"/><w:gridCol w:w="5367"/><w:gridCol w:w="2520"/></w:tblGrid><w:tr>' +
      cell(1255, `<w:r>${rPr}<w:t xml:space="preserve">Prepared By: </w:t></w:r><w:bookmarkStart w:id="7" w:name="Creator"/><w:bookmarkEnd w:id="7"/>`) +
      cell(5367, '') +
      cell(2520, `<w:r>${rPr}<w:t>DIGITALLY APPROVE DOCUMENT</w:t></w:r>`) +
      '</w:tr></w:tbl></w:ftr>';
    const files = { 'word/footer1.xml': strToU8(footer) };
    writeMarks(files, { Creator: 'author' });
    const out = strFromU8(files['word/footer1.xml']);
    const cells = [...out.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((m) => m[0]);
    expect(cells[0]).not.toContain('Creator');
    expect(cells[1]).toContain(
      `<w:bookmarkStart w:id="7" w:name="Creator"/><w:r>${rPr}<w:t xml:space="preserve">{{author}}</w:t></w:r><w:bookmarkEnd w:id="7"/>`,
    );
    expect(cells.every((c) => c.includes('<w:vAlign w:val="center"/>'))).toBe(true);
    // "DIGITALLY APPROVE DOCUMENT" (26 letters at 8 pt) gets the room it needs from the wide empty cell.
    const widths = cells.map((c) => Number(/w:tcW w:w="(\d+)"/.exec(c)![1]));
    expect(widths[2]).toBe(26 * 16 * 7 + 200);
    expect(widths.reduce((a, b) => a + b)).toBe(1255 + 5367 + 2520);
    expect(out).toContain(`<w:gridCol w:w="${widths[2]}"/>`);
  });
});

describe('signatures printed on the memo', () => {
  it('shows each person once, with their latest signature, in signing order', () => {
    const rows = [
      { actor_id: 'omar', decided_at: '2026-12-13T08:00:00Z' },
      { actor_id: 'faisal', decided_at: '2026-12-13T09:00:00Z' },
      { actor_id: 'omar', decided_at: '2026-12-13T10:00:00Z' },
    ];
    expect(oneSignatureEach(rows)).toEqual([
      { actor_id: 'faisal', decided_at: '2026-12-13T09:00:00Z' },
      { actor_id: 'omar', decided_at: '2026-12-13T10:00:00Z' },
    ]);
  });
});
