/**
 * Reading a page in the browser: an image or the first page of a PDF drawn on a canvas, the
 * PDF's own text as lines, and text recognition (Arabic and English) with tesseract.js. All
 * assets are served by the portal (see scripts/copy-ocr-assets.mjs): nothing leaves the
 * device and no outside service is called. Loaded on demand with its libraries.
 */

/** One line of text, how sure the reader is (0 to 1), and where it is on the canvas (text recognition only). */
export interface PageLine {
  text: string;
  confidence: number;
  box?: { x: number; y: number; w: number; h: number };
  /** The line's words and where each starts (text recognition only), to put a mixed line back in reading order. */
  words?: { text: string; x: number }[];
}

const MAX_SIDE = 2200;

export const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

export async function renderImage(file: File): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

export async function renderPdf(file: File): Promise<{ canvas: HTMLCanvasElement; lines: PageLine[] }> {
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
  const lines: PageLine[] = [];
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

export async function recognise(canvas: HTMLCanvasElement): Promise<PageLine[]> {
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
    const lines: PageLine[] = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs)
        for (const l of p.lines)
          lines.push({
            text: l.text.trim(),
            confidence: l.confidence / 100,
            box: { x: l.bbox.x0, y: l.bbox.y0, w: l.bbox.x1 - l.bbox.x0, h: l.bbox.y1 - l.bbox.y0 },
            words: l.words.map((w) => ({ text: w.text, x: w.bbox.x0 })),
          });
    return lines.filter((l) => l.text);
  } finally {
    await worker.terminate();
  }
}
