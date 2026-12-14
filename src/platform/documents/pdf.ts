import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { minimalDocx } from './docx';

/** Turns a .docx into a PDF; null when it cannot (no converter installed, or it failed). */
export type PdfConverter = (docx: Uint8Array) => Promise<Buffer | null>;

const TIMEOUT_MS = 90_000;

/**
 * LibreOffice's PDF export options: the PDF is locked against changes (no editing, no form filling,
 * no comments, no copying; printing allowed) behind a random permissions password that is never
 * kept, so nobody can lift the lock in a standard PDF reader.
 */
function lockedExport(): string {
  const options = {
    RestrictPermissions: { type: 'boolean', value: 'true' },
    PermissionPassword: { type: 'string', value: randomBytes(24).toString('base64url') },
    Changes: { type: 'long', value: '0' },
    EnableCopyingOfContent: { type: 'boolean', value: 'false' },
    Printing: { type: 'long', value: '2' },
  };
  return `pdf:writer_pdf_Export:${JSON.stringify(options)}`;
}

/**
 * PDF through LibreOffice in headless mode (`soffice`), run by the worker. Each conversion gets its
 * own temporary folder and LibreOffice profile, so conversions can run side by side, and both are
 * removed afterwards. Empty `binary` turns PDFs off. `warmUp` makes one throw-away conversion at start.
 */
export function libreOfficePdf(binary: string, onError: (message: string) => void = () => {}, options: { warmUp?: boolean } = {}): PdfConverter {
  const convert = converter(binary, onError);
  // The first LibreOffice start on a machine is the slow one (fonts and settings are set up); do it now, in the
  // background, so the first memo preview or letter a person asks for does not wait for it.
  if (options.warmUp && binary) void convert(minimalDocx(['.'])).catch(() => undefined);
  return convert;
}

function converter(binary: string, onError: (message: string) => void): PdfConverter {
  return async (docx) => {
    if (!binary) return null;
    const dir = await mkdtemp(path.join(tmpdir(), 'portal-pdf-'));
    try {
      const input = path.join(dir, 'document.docx');
      await writeFile(input, docx);
      await new Promise<void>((resolve, reject) => {
        execFile(
          binary,
          [
            `-env:UserInstallation=${pathToFileURL(path.join(dir, 'profile')).href}`,
            '--headless',
            '--norestore',
            '--convert-to',
            lockedExport(),
            '--outdir',
            dir,
            input,
          ],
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
