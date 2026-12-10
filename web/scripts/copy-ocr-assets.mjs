#!/usr/bin/env node
// Invoice reading runs in the browser with no outside service: the OCR worker, its
// WebAssembly engine and the Arabic and English language data are served by the portal
// itself from /ocr/ (copied here from node_modules before dev and build; not committed).
import { copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(web, 'node_modules');
const out = path.join(web, 'public/ocr');
const files = [
  ['tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ...['', '-simd', '-relaxedsimd'].flatMap((v) => [
    [`tesseract.js-core/tesseract-core${v}-lstm.wasm.js`, `tesseract-core${v}-lstm.wasm.js`],
    [`tesseract.js-core/tesseract-core${v}-lstm.js`, `tesseract-core${v}-lstm.js`],
  ]),
  ['@tesseract.js-data/ara/4.0.0_best_int/ara.traineddata.gz', 'ara.traineddata.gz'],
  ['@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
];
await mkdir(out, { recursive: true });
for (const [from, to] of files) {
  const src = path.join(nm, from);
  const dst = path.join(out, to);
  const [a, b] = await Promise.all([stat(src), stat(dst).catch(() => null)]);
  if (!b || b.size !== a.size) await copyFile(src, dst);
}
console.log(`OCR assets ready in public/ocr (${files.length} files)`);
