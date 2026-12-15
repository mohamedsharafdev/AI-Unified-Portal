import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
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
 * PDF through LibreOffice in headless mode (`soffice`). Each conversion gets its own temporary
 * folder, removed afterwards. LibreOffice's profile (its settings and font cache), slow to make,
 * is kept and reused: a few profiles, one conversion on each at a time, so conversions still run
 * side by side and the next memo preview does not pay for a new profile. A conversion that fails
 * throws its profile away (a broken one is never reused). Empty `binary` turns PDFs off.
 * `warmUp` makes the profiles at start, in the background.
 */
export function libreOfficePdf(binary: string, onError: (message: string) => void = () => {}, options: { warmUp?: boolean } = {}): PdfConverter {
  const convert = converter(binary, onError);
  // The first LibreOffice start on a machine is the slow one (fonts and settings are set up); do it now, in the
  // background, for every profile, so the first memo previews or letters people ask for do not wait for it.
  if (options.warmUp && binary) for (let i = 0; i < PROFILES; i++) void convert(minimalDocx(['.'])).catch(() => undefined);
  return convert;
}

/** How many LibreOffice profiles (so conversions at once): two, or one on a single-core machine. */
const PROFILES = Math.max(1, Math.min(2, availableParallelism()));

function converter(binary: string, onError: (message: string) => void): PdfConverter {
  const pool = profilePool(PROFILES);
  return async (docx) => {
    if (!binary) return null;
    const dir = await mkdtemp(path.join(tmpdir(), 'portal-pdf-'));
    const profile = await pool.take();
    let broken = false;
    try {
      const input = path.join(dir, 'document.docx');
      await writeFile(input, docx);
      await new Promise<void>((resolve, reject) => {
        execFile(
          binary,
          [
            `-env:UserInstallation=${pathToFileURL(profile).href}`,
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
      broken = true;
      onError((e as Error).message.slice(0, 300));
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true });
      if (broken) await rm(profile, { recursive: true, force: true });
      pool.give(profile);
    }
  };
}

/** LibreOffice profile folders, each lent to one conversion at a time; a conversion waits for a free one. */
function profilePool(size: number) {
  const root = path.join(tmpdir(), `portal-lo-${process.pid}-${randomBytes(4).toString('hex')}`);
  const free = Array.from({ length: size }, (_, i) => path.join(root, `profile-${i}`));
  const waiting: ((profile: string) => void)[] = [];
  return {
    take: (): Promise<string> => {
      const profile = free.pop();
      return profile ? Promise.resolve(profile) : new Promise((resolve) => waiting.push(resolve));
    },
    give: (profile: string) => {
      const next = waiting.shift();
      if (next) next(profile);
      else free.push(profile);
    },
  };
}

/** Is a converter installed? Used by tests and the health of the worker image. */
export async function pdfAvailable(binary: string): Promise<boolean> {
  if (!binary) return false;
  return new Promise((resolve) => execFile(binary, ['--version'], { timeout: 20_000 }, (err) => resolve(!err)));
}
