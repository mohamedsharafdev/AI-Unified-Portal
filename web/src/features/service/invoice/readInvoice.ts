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

const MAX_SIDE = 2200;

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

async function renderImage(file: File): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

async function renderPdf(file: File): Promise<{ canvas: HTMLCanvasElement; lines: TextLine[] }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = '/ocr/pdf.worker.min.mjs';
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  const first = await doc.getPage(1);
  const base = first.getViewport({ scale: 1 });
  const viewport = first.getViewport({ scale: Math.min(3, MAX_SIDE / Math.max(base.width, base.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await first.render({ canvas, viewport }).promise;

  // The PDF's own text, put back into lines by position (first three pages).
  const lines: TextLine[] = [];
  for (let n = 1; n <= Math.min(3, doc.numPages); n++) {
    const p = n === 1 ? first : await doc.getPage(n);
    const content = await p.getTextContent();
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of content.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 3);
      const row = rows.get(y) ?? [];
      row.push({ x: it.transform[4], s: it.str });
      rows.set(y, row);
    }
    for (const y of [...rows.keys()].sort((a, b) => b - a)) {
      const text = rows
        .get(y)!
        .sort((a, b) => a.x - b.x)
        .map((r) => r.s)
        .join(' ');
      lines.push({ text, confidence: 1 });
    }
  }
  await task.destroy();
  return { canvas, lines };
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

async function recognise(canvas: HTMLCanvasElement): Promise<TextLine[]> {
  const { createWorker } = await import('tesseract.js');
  // Served by the portal (see scripts/copy-ocr-assets.mjs): no call to any outside site.
  const worker = await createWorker(['ara', 'eng'], 1, {
    workerPath: '/ocr/worker.min.js',
    corePath: '/ocr/',
    langPath: '/ocr',
    gzip: true,
    workerBlobURL: false,
  });
  try {
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const lines: TextLine[] = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs) for (const l of p.lines) lines.push({ text: l.text.trim(), confidence: l.confidence / 100 });
    return lines.filter((l) => l.text);
  } finally {
    await worker.terminate();
  }
}
