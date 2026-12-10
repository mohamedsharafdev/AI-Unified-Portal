import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, signIn } from './support/portal';

/**
 * Word documents with signatures and stamps:
 *  Omar draws his signatures and makes the Sales stamp; Huda adds an Arabic Word letter to the
 *  Leave request service and maps its tags; Sara publishes it; Layla asks for leave, Omar approves,
 *  and the request shows the signed letter, which downloads as a Word file.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (!shots) return;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true, animations: 'disabled' });
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** A short signature drawn with the mouse. */
async function sign(page: Page, pad: ReturnType<Page['locator']>, seed: number) {
  const box = (await pad.boundingBox())!;
  const y0 = box.y + box.height * 0.6;
  await page.mouse.move(box.x + box.width * 0.2, y0);
  await page.mouse.down();
  for (let i = 0; i <= 40; i++) {
    const x = box.x + box.width * (0.2 + (i / 40) * 0.6);
    const y = y0 - Math.sin(i / (3 + seed)) * 28 - (i % 9 < 4 ? 10 : -6);
    await page.mouse.move(x, y, { steps: 2 });
  }
  await page.mouse.up();
  await page.mouse.move(box.x + box.width * 0.55, y0 + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, y0 + 4, { steps: 8 });
  await page.mouse.up();
}

test.describe.configure({ mode: 'serial' });

test('Omar keeps his signatures and the Sales stamp', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'set-up runs once');
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/signature');
  await expect(omar.getByRole('heading', { name: 'My signature' })).toBeVisible();
  for (const [i, label] of [
    [0, 'Arabic signature'],
    [1, 'English signature'],
  ] as const) {
    // Each card: the heading, then either the saved signature (Change) or the drawing pad.
    const card = omar.locator('main .mantine-Card-root').filter({ has: omar.getByRole('heading', { name: label }) });
    const change = card.getByRole('button', { name: 'Change' });
    if (await change.isVisible()) await change.click();
    await sign(omar, card.getByRole('img', { name: /Drawing area/ }), i);
    await card.getByRole('button', { name: 'Use this signature' }).click();
    await expect(omar.getByText(`${label} saved`)).toBeVisible();
  }
  await expect(omar.getByAltText('Your Arabic signature')).toBeVisible();
  await expect(omar.getByAltText('Your English signature')).toBeVisible();
  await shot(omar, 'd01-signature-en');
  await expectAccessible(omar, 'signature page');

  await go(omar, '/studio/departments');
  await omar
    .getByRole('link', { name: /^Sales/ })
    .first()
    .click();
  const modal = omar.getByRole('dialog');
  await modal.getByRole('button', { name: /^Make (again )?from the name/ }).click();
  await expect(modal.getByAltText(/Stamp of/)).toBeVisible();
  await shot(omar, 'd02-stamp-preview-en');
  await modal.getByRole('button', { name: 'Use this stamp' }).click();
  await expect(omar.getByText('Stamp saved')).toBeVisible();
  await omar.context().close();
});

test('Huda adds an Arabic Word letter to Leave request; Sara publishes it', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'set-up runs once');
  const huda = await signIn(browser, 'huda', 'en');
  await go(huda, '/studio/apps/cw/services/leave');
  await huda.getByRole('button', { name: 'Add Word template' }).click();
  const dialog = huda.getByRole('dialog', { name: 'New Word template' });
  await dialog.getByLabel(/^Name \(English\)/).fill('Leave approval letter');
  await dialog.getByLabel('Name (Arabic)').fill('خطاب الموافقة على الإجازة');
  await dialog.getByRole('button', { name: 'Create and upload the file' }).click();
  await huda.waitForURL(/\/documents\//);
  await huda.locator('input[type=file]').setInputFiles(path.join(here, '../../docs/testing/samples/leave-approval-letter-ar.docx'));
  await expect(huda.getByText('10 tags found')).toBeVisible();
  // Tags named like the form's fields are matched already; the signatory line is fixed text.
  await expect(huda.getByRole('combobox', { name: 'What fills {{leaveType}}' })).toHaveValue('Type of leave');
  await huda.getByRole('combobox', { name: 'What fills {{issuer}}' }).click();
  await huda.getByRole('option', { name: 'Fixed text' }).click();
  await huda.getByRole('textbox', { name: 'Fixed text' }).fill('إدارة الموارد البشرية');
  await huda.getByRole('button', { name: 'Save draft' }).click();
  await expect(huda.getByText('Draft saved')).toBeVisible();
  await expect(huda.getByText('All filled')).toBeVisible();
  await shot(huda, 'd03-template-editor-en');
  await expectAccessible(huda, 'template editor');
  const editorUrl = new URL(huda.url()).pathname;
  await huda.context().close();

  const sara = await signIn(browser, 'sara', 'ar');
  await go(sara, editorUrl);
  await expect(sara.getByRole('heading', { name: 'خطاب الموافقة على الإجازة' })).toBeVisible();
  await shot(sara, 'd04-template-editor-ar');
  await sara.getByRole('button', { name: 'نشر' }).click();
  await expect(sara.getByText(/تم النشر/)).toBeVisible();
  await go(sara, '/studio/apps/cw/services/leave');
  await expect(sara.getByText(/مستخدم · الإصدار/)).toBeVisible();
  await shot(sara, 'd05-service-documents-ar');
  await sara.context().close();
});

test('Approving a leave request makes the signed letter', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough for the flow');
  const layla = await signIn(browser, 'layla', 'en');
  await go(layla, '/services/leave');
  await layla.getByRole('combobox', { name: /^Type of leave/ }).click();
  await layla.getByRole('option', { name: 'Annual' }).click();
  await layla.getByLabel(/^First day/).fill(day(20));
  await layla.getByLabel(/^Last day/).fill(day(24));
  await layla.getByLabel(/^Notes for your manager/).fill('Travelling with family; Yousef covers my accounts.');
  await layla.getByRole('button', { name: /^Submit/ }).click();
  await layla.waitForURL(/\/requests\//);
  const requestPath = new URL(layla.url()).pathname;

  const omar = await signIn(browser, 'omar', 'ar');
  await go(omar, requestPath);
  await omar
    .getByRole('button', { name: /^موافقة$/ })
    .last()
    .click();
  await expect(omar.getByRole('button', { name: /^موافقة$/ })).toHaveCount(0);

  // Made by the worker a moment after approval.
  await expect
    .poll(
      async () => {
        await go(omar, '/');
        await go(omar, requestPath);
        return omar.getByRole('region', { name: 'المستندات' }).isVisible();
      },
      { timeout: 30_000, intervals: [1500] },
    )
    .toBe(true);
  const docs = omar.getByRole('region', { name: 'المستندات' });
  await expect(docs.getByText(/خطاب الموافقة على الإجازة REQ/)).toBeVisible();
  await shot(omar, 'd06-request-documents-ar');
  const download = omar.waitForEvent('download');
  await docs.getByRole('button', { name: /^تنزيل/ }).click();
  const file = await download;
  // A Word file (zip): its first bytes are PK.
  const saved = test.info().outputPath('letter.docx');
  await file.saveAs(saved);
  expect((await readFile(saved)).subarray(0, 2).toString()).toBe('PK');
  if (shots) await file.saveAs(`${shots}/approved-letter.docx`);

  await go(layla, '/');
  await go(layla, requestPath);
  await expect(layla.getByRole('region', { name: 'Documents' })).toBeVisible();
  await layla
    .getByRole('region', { name: 'Documents' })
    .getByRole('button', { name: /Signed by/ })
    .click();
  await expect(layla.getByText(/Line manager · Sales|المدير المباشر/).first()).toBeVisible();
  await shot(layla, 'd07-request-documents-en');
  await expectAccessible(layla, 'request documents');
  await omar.context().close();
  await layla.context().close();
});

test('My signature on a phone, in Arabic', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone layout');
  const omar = await signIn(browser, 'omar', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  await go(omar, '/signature');
  await expect(omar.getByRole('heading', { name: 'توقيعي' })).toBeVisible();
  await shot(omar, 'd08-signature-phone-ar');
  await expectAccessible(omar, 'signature phone');
  await omar.context().close();
});
