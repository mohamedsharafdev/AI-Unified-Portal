import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Turns a .docx into a PDF; null when it cannot (no converter installed, or it failed). */
export type PdfConverter = (docx: Uint8Array) => Promise<Buffer | null>;

const TIMEOUT_MS = 90_000;

/**
 * PDF through LibreOffice in headless mode (`soffice`), run by the worker. Each conversion gets its
 * own temporary folder and LibreOffice profile, so conversions can run side by side, and both are
 * removed afterwards. Empty `binary` turns PDFs off.
 */
export function libreOfficePdf(binary: string, onError: (message: string) => void = () => {}): PdfConverter {
  return async (docx) => {
    if (!binary) return null;
    const dir = await mkdtemp(path.join(tmpdir(), 'portal-pdf-'));
    try {
      const input = path.join(dir, 'document.docx');
      await writeFile(input, docx);
      await new Promise<void>((resolve, reject) => {
        execFile(
          binary,
          [`-env:UserInstallation=${pathToFileURL(path.join(dir, 'profile')).href}`, '--headless', '--norestore', '--convert-to', 'pdf', '--outdir', dir, input],
          { timeout: TIMEOUT_MS, windowsHide: true },
          (err) => (err ? reject(err) : resolve()),
        );
      });
      const pdf = await readFile(path.join(dir, 'document.pdf'));
      return pdf.subarray(0, 5).toString('latin1') === '%PDF-' ? pdf : null;
    } catch (e) {
      onError((e as Error).message.slice(0, 300));
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/** Is a converter installed? Used by tests and the health of the worker image. */
export async function pdfAvailable(binary: string): Promise<boolean> {
  if (!binary) return false;
  return new Promise((resolve) => execFile(binary, ['--version'], { timeout: 20_000 }, (err) => resolve(!err)));
}
