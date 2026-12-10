import { recognise, renderImage, renderPdf } from '../../ocr/pageReader';
import { decodeZatcaQr, type FilledValue, fromQr, fromText, type InvoiceTarget, type Source, type TextLine } from './invoiceParse';

/**
 * Reads an invoice file in the browser (nothing leaves the device and no paid service is
 * used): renders the first page, looks for the ZATCA QR code, then uses the PDF's own
 * text, and only when there is none runs text recognition (Arabic and English) on the page.
 * Loaded on demand, with its libraries, the first time a requester attaches an invoice.
 */
export interface InvoiceReading {
  values: Record<string, FilledValue>;
  /** The best source that filled anything, or null when nothing could be read. */
  source: Source | null;
}

export async function readInvoice(file: File, targets: InvoiceTarget[]): Promise<InvoiceReading> {
  const values: Record<string, FilledValue> = {};
  const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!pdf && !file.type.startsWith('image/')) return { values, source: null };

  const page = pdf ? await renderPdf(file) : { canvas: await renderImage(file), lines: [] as TextLine[] };
  let rest = targets;
  let source: Source | null = null;

  const qrText = await findQr(page.canvas);
  const qr = qrText ? decodeZatcaQr(qrText) : null;
  if (qr) {
    rest = fromQr(qr, rest, values);
    source = 'qr';
  }
  if (rest.length && page.lines.length > 2) {
    const before = rest.length;
    rest = fromText(page.lines, rest, 'text', values);
    if (rest.length < before) source ??= 'text';
  }
  if (rest.length && page.lines.length <= 2) {
    const lines = await recognise(page.canvas);
    const before = rest.length;
    rest = fromText(lines, rest, 'ocr', values);
    if (rest.length < before) source ??= 'ocr';
  }
  return { values, source };
}

async function findQr(canvas: HTMLCanvasElement): Promise<string | null> {
  const { default: jsQR } = await import('jsqr');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const scan = (x: number, y: number, w: number, h: number) => {
    const img = ctx.getImageData(x, y, w, h);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
  };
  const { width: w, height: h } = canvas;
  // The whole page, then its quarters (a small code in a corner is found more easily on its own).
  const tries: [number, number, number, number][] = [
    [0, 0, w, h],
    [0, 0, w / 2, h / 2],
    [w / 2, 0, w / 2, h / 2],
    [0, h / 2, w / 2, h / 2],
    [w / 2, h / 2, w / 2, h / 2],
  ];
  for (const [x, y, cw, ch] of tries) {
    const found = scan(Math.floor(x), Math.floor(y), Math.ceil(cw), Math.ceil(ch));
    if (found) return found;
  }
  return null;
}
