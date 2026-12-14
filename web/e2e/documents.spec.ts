import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, signIn } from './support/portal';

/**
 * Word documents: while designing the Leave request service, Huda adds her own Arabic Word letter
 *  and maps its tags; Sara publishes it; Layla asks for leave, Omar approves, and the completed
 *  request offers the letter, with the approvals table at the bottom, as a locked PDF.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string, fullPage = true) {
  if (!shots) return;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage, animations: 'disabled' });
}
/** The local stack's worker has LibreOffice; CI's has not. */
const pdfExpected = !process.env.CI;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

test('While designing Leave request, Huda adds her own Arabic Word letter and maps it; Sara publishes it', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'set-up runs once');
  const huda = await signIn(browser, 'huda', 'en');
  await go(huda, '/studio/apps/cw/services/leave');
  await huda.getByRole('button', { name: /^(Edit|Continue editing)/ }).click();
  await huda.waitForURL(/\/design\//);
  // The design steps include the Word documents, before review.
  await huda
    .getByRole('navigation', { name: /steps/i })
    .getByRole('button', { name: /Word documents/ })
    .click();
  await expect(huda.getByRole('heading', { level: 2, name: 'Word documents' })).toBeVisible();
  await expect(huda.getByRole('button', { name: 'Next: Review and send' })).toBeVisible();
  const designUrl = new URL(huda.url());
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
  // Back to the design step, where the template is listed; then leave the service as it was.
  await huda.getByRole('link', { name: 'Back to the service design' }).click();
  await huda.waitForURL((u) => u.pathname === designUrl.pathname && u.search.includes('step=documents'));
  await expect(huda.getByRole('link', { name: /Leave approval letter/ }).first()).toBeVisible();
  await shot(huda, 'd02-design-step-en');
  await huda.getByRole('button', { name: 'Discard draft' }).click();
  await huda.getByRole('dialog').getByRole('button', { name: 'Discard draft' }).click();
  await huda.waitForURL(/\/studio\/apps\/cw/);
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

test('Once a leave request is approved and complete, its letter downloads as a PDF that cannot be edited', async ({ browser }, info) => {
  test.setTimeout(180_000);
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
        await go(omar, '/tasks/inbox');
        await go(omar, requestPath);
        return omar.getByRole('region', { name: 'المستندات' }).isVisible();
      },
      // The first PDF of a fresh worker waits for LibreOffice to start.
      { timeout: 90_000, intervals: [1500] },
    )
    .toBe(true);
  const docs = omar.getByRole('region', { name: 'المستندات' });
  // Repeated local runs add the same letter again: any one of them will do.
  await expect(docs.getByText(/خطاب الموافقة على الإجازة REQ/).first()).toBeVisible();
  await shot(omar, 'd06-request-documents-ar');
  // Only a PDF, locked against changes, by the request's title (next to Print) and in the card.
  // CI machines have no LibreOffice: there the card says the PDF is not ready and no button shows.
  await expect(docs.getByRole('button', { name: /بصيغة Word/ })).toHaveCount(0);
  if (pdfExpected) {
    const download = omar.waitForEvent('download');
    await omar
      .getByRole('button', { name: /^تحميل PDF: خطاب الموافقة على الإجازة/ })
      .first()
      .click();
    const file = await download;
    const saved = test.info().outputPath('letter.pdf');
    await file.saveAs(saved);
    if (shots) await file.saveAs(`${shots}/approved-letter.pdf`);
    const pdf = (await readFile(saved)).toString('latin1');
    expect(pdf.slice(0, 5)).toBe('%PDF-');
    expect(pdf).toContain('/Encrypt');
  } else {
    await expect(docs.getByText('ملف PDF غير جاهز')).toBeVisible();
  }

  await go(layla, '/tasks/inbox');
  await go(layla, requestPath);
  await expect(layla.getByRole('region', { name: 'Documents' })).toBeVisible();
  await layla
    .getByRole('region', { name: 'Documents' })
    .getByRole('button', { name: /Approved at 1 stage/ })
    .first()
    .click();
  await expect(layla.getByText(/Line manager · Sales|المدير المباشر/).first()).toBeVisible();
  await shot(layla, 'd07-request-documents-en');
  await expectAccessible(layla, 'request documents');

  // On a phone, in Arabic: the buttons sit under the letter's name.
  const phone = await signIn(browser, 'layla', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  await go(phone, requestPath);
  const phoneDocs = phone.getByRole('region', { name: 'المستندات' });
  await expect(phoneDocs.getByText(/خطاب الموافقة على الإجازة/).first()).toBeVisible();
  await phoneDocs.scrollIntoViewIfNeeded();
  // The screen as seen (a full-page picture would repeat the sticky top bar mid-page).
  await shot(phone, 'd08-request-documents-phone-ar', false);
  await expectAccessible(phone, 'request documents phone');
  await phone.context().close();
  await omar.context().close();
  await layla.context().close();
});
