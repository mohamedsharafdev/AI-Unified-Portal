import { beforeAll, describe, expect, it } from 'vitest';
import { minimalDocx } from '../../src/platform/documents/docx';
import { libreOfficePdf, pdfAvailable } from '../../src/platform/documents/pdf';

const binary = process.env.DOCUMENTS_PDF_CONVERTER ?? 'soffice';

describe('PDF from Word', () => {
  let installed = false;
  beforeAll(async () => {
    installed = await pdfAvailable(binary);
  });

  it('gives no PDF, and says why, when there is no converter', async () => {
    const errors: string[] = [];
    expect(await libreOfficePdf('/nonexistent/soffice', (m) => errors.push(m))(minimalDocx(['x']))).toBeNull();
    expect(errors).toHaveLength(1);
    expect(await libreOfficePdf('')(minimalDocx(['x']))).toBeNull();
  });

  // Needs LibreOffice (the worker image, the local stack); a machine without it skips this one.
  it('converts a Word document with LibreOffice, locked against changes', async (ctx) => {
    if (!installed) ctx.skip();
    const pdf = await libreOfficePdf(binary)(minimalDocx(['مرحبا', 'Hello']));
    expect(pdf?.subarray(0, 5).toString()).toBe('%PDF-');
    // Encrypted with permissions: no changes (bit 4 of /P is off), printing allowed (bit 3 on).
    const text = pdf!.toString('latin1');
    expect(text).toContain('/Encrypt');
    const p = Number(/\/P (-?\d+)/.exec(text)![1]);
    expect(p & 8).toBe(0);
    expect(p & 4).toBe(4);
  }, 120_000);

  // LibreOffice's profile is kept between conversions; more conversions than profiles wait their turn.
  it('converts several documents at once, again and again, on kept profiles', async (ctx) => {
    if (!installed) ctx.skip();
    const convert = libreOfficePdf(binary);
    const first = await Promise.all(['One', 'Two', 'Three'].map((w) => convert(minimalDocx([w]))));
    const again = await convert(minimalDocx(['Four']));
    for (const pdf of [...first, again]) expect(pdf?.subarray(0, 5).toString()).toBe('%PDF-');
  }, 240_000);
});
