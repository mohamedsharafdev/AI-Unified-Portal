import { describe, expect, it } from 'vitest';
import { decodeZatcaQr, type FilledValue, fromQr, fromText, type InvoiceTarget, normalize, parseAmount, parseDate } from './invoiceParse';

/** A ZATCA QR payload: TLV records (tag, length, UTF-8 value), base64. */
function tlv(values: string[]): string {
  const enc = new TextEncoder();
  const bytes = values.flatMap((v, i) => {
    const b = [...enc.encode(v)];
    return [i + 1, b.length, ...b];
  });
  return btoa(String.fromCharCode(...bytes));
}

const targets: InvoiceTarget[] = [
  { key: 'supplier', type: 'text', read: 'seller' },
  { key: 'vatNo', type: 'text', read: 'vatNumber' },
  { key: 'invoiceDate', type: 'date', read: 'date' },
  { key: 'amount', type: 'number', read: 'total' },
  { key: 'vatAmount', type: 'number', read: 'vat' },
  { key: 'invoiceNo', type: 'text', read: 'invoiceNumber' },
];

describe('invoice reading', () => {
  it('decodes a ZATCA QR code (Arabic seller name)', () => {
    const qr = decodeZatcaQr(tlv(['شركة الخليج للتجارة', '310122393500003', '2026-11-20T10:15:00Z', '1150.00', '150.00']))!;
    expect(qr).toEqual({ seller: 'شركة الخليج للتجارة', vatNumber: '310122393500003', timestamp: '2026-11-20T10:15:00Z', total: '1150.00', vat: '150.00' });
    const out: Record<string, FilledValue> = {};
    const rest = fromQr(qr, targets, out);
    expect(rest.map((t) => t.key)).toEqual(['invoiceNo']);
    expect(out.invoiceDate!.value).toBe('2026-11-20');
    expect(out.amount).toEqual({ value: 1150, confidence: 1, source: 'qr' });
  });

  it('rejects text that is not a ZATCA code', () => {
    expect(decodeZatcaQr('https://example.com')).toBeNull();
    expect(decodeZatcaQr(btoa('hello world'))).toBeNull();
  });

  it('reads values after Arabic and English labels', () => {
    const lines = [
      'فاتورة ضريبية Tax Invoice',
      'Invoice No: INV-2026/0412',
      'اسم المورد: مؤسسة النخبة للتوريدات',
      'الرقم الضريبي: ٣١٠١٢٢٣٩٣٥٠٠٠٠٣',
      'Invoice Date 20/11/2026',
      'Subtotal 1,000.00',
      'VAT 15% 150.00',
      'Total including VAT 1,150.00 الإجمالي شامل الضريبة',
    ].map((text) => ({ text, confidence: 1 }));
    const out: Record<string, FilledValue> = {};
    expect(fromText(lines, targets, 'text', out)).toEqual([]);
    expect(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.value]))).toEqual({
      supplier: 'مؤسسة النخبة للتوريدات',
      vatNo: '310122393500003',
      invoiceDate: '2026-11-20',
      amount: 1150,
      vatAmount: 150,
      invoiceNo: 'INV-2026/0412',
    });
  });

  it('uses the words the Studio gave first, and the next line when the value sits below', () => {
    const lines = [
      { text: 'Purchase order ref.', confidence: 0.9 },
      { text: 'PO-7781', confidence: 0.8 },
    ];
    const out: Record<string, FilledValue> = {};
    fromText(lines, [{ key: 'po', type: 'text', read: 'label', anchors: ['purchase order ref'] }], 'ocr', out);
    expect(out.po!.value).toBe('PO-7781');
    expect(out.po!.confidence).toBeLessThan(0.85);
  });

  it('normalises digits and letters', () => {
    expect(normalize('الإجمالي ١٬١٥٠٫٥٠')).toBe('الاجمالي 1,150.50');
    expect(parseAmount('VAT 15% ٢٥٠٫٠٠')).toBe(250);
    expect(parseDate('2026.11.03')).toBe('2026-11-03');
    expect(parseDate('03-11-1448')).toBeNull();
  });
});

describe('invoice reading: recognised text', () => {
  it('keeps the case of names, and does not take the VAT number for the VAT amount', () => {
    const lines = [
      'اسم المورد: Al Noor Seafood Trading',
      'VAT Number: 300456789100003',
      'PO Number: PO-8120',
      'Subtotal 22,500.00',
      'VAT 15% 3,375.00',
      'Total including VAT 25,875.00',
    ].map((text) => ({ text, confidence: 0.8 }));
    const out: Record<string, FilledValue> = {};
    fromText(lines, targets, 'ocr', out);
    expect(out.supplier!.value).toBe('Al Noor Seafood Trading');
    expect(out.vatAmount!.value).toBe(3375);
    expect(out.amount!.value).toBe(25875);
  });
});
