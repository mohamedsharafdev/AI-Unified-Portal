import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, signIn, openServices, openPortal, openSubmitted } from './support/portal';

/**
 * Phase 4: a Job Change Request (loaded from its JSON definition through the
 * Studio) from the portal to closure: auto-filled employee fields, a required
 * file, a field only the manager fills, a return to the requester and the
 * resubmission, HR's fields, the executive's mandatory comment, and the
 * follow-up task that closes the request.
 */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

async function pick(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByLabel(label).first().click();
  await page.getByRole('option', { name: option }).click();
}

async function openFromInbox(page: Page, number: string) {
  // The worker hands the request on a moment after a decision or resubmission: reopen the Inbox until it is there.
  await expect
    .poll(
      async () => {
        await openPortal(page);
        return page.getByRole('link', { name: number }).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await page.getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Your decision|قرارك/ })).toBeVisible();
}

async function decide(page: Page, decision: RegExp, comment?: string) {
  if (comment) await page.getByLabel(/^Comment|^التعليق/).fill(comment);
  await page.getByRole('button', { name: decision }).last().click();
}

test('Job change request: stage fields, return and resubmit, fulfilment, closure', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone layout is checked by the Arabic run below');
  const layla = await signIn(browser, 'layla', 'en');
  await openServices(layla);
  await layla.getByRole('link', { name: /^Job change request/ }).click();
  await expect(layla.getByRole('heading', { level: 1, name: 'Job change request' })).toBeVisible();
  // Auto-filled from the sign-in (SSO) profile, read-only; approver-only fields are not on the form.
  await expect(layla.getByLabel('Employee ID')).toHaveValue('E-1001');
  await expect(layla.getByLabel('Current department')).toHaveValue('Sales');
  await expect(layla.getByLabel('Proposed monthly salary')).toHaveCount(0);
  await pick(layla, 'Type of change', 'Promotion');
  await layla.getByLabel('Proposed job title').fill('Regional sales lead');
  await layla.getByLabel('Effective date').fill('2027-03-01');
  await layla.getByLabel('Justification').fill('Has led the western region for two years.');
  await shot(layla, '01-new-request');
  await expectAccessible(layla, 'job change form');
  // Both files picked at once on the new form upload in place: no draft step, no navigation.
  const chooser = layla.waitForEvent('filechooser');
  await layla.getByRole('button', { name: 'Add files' }).click();
  await (
    await chooser
  ).setFiles([
    { name: 'appraisal.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 appraisal') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes from the appraisal meeting.') },
  ]);
  await expect(layla).toHaveURL(/\/services\//);
  await expect(layla.getByRole('button', { name: 'appraisal.pdf', exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await expect(layla.getByRole('button', { name: 'notes.txt', exact: true }).first()).toBeVisible({ timeout: 20_000 });
  // The virus scan runs in the worker; the request can be sent once it is clean.
  await expect(layla.getByText(/Checking for viruses|جارٍ الفحص/)).toHaveCount(0, { timeout: 30_000 });
  // Beside the form, the request as approvers will read it; a file opens in that place.
  const preview = layla.getByRole('complementary', { name: 'Preview' });
  await expect(preview.getByText('Regional sales lead')).toBeVisible();
  await layla.getByRole('button', { name: 'appraisal.pdf', exact: true }).first().click();
  await expect(preview.getByRole('region', { name: 'File: appraisal.pdf' })).toBeVisible();
  await shot(layla, '02-draft-with-file');
  await preview.getByRole('button', { name: 'Close file' }).click();
  await expect(preview.getByText('Regional sales lead')).toBeVisible();
  await layla.getByRole('button', { name: 'Submit' }).click();
  // Back on Self portal; the request is opened from My requests.
  const { number, path: requestPath } = await openSubmitted(layla);

  // Line manager: must give a recommendation (the stage's field) to approve.
  const omar = await signIn(browser, 'omar', 'en');
  await openFromInbox(omar, number);
  await expect(omar.getByText('Your input at this stage')).toBeVisible();
  // In the inbox preview a file opens under the answers; the decision and approval path stay below it.
  // Arrows (buttons or keys) step to the request's other file.
  await omar.getByRole('button', { name: 'appraisal.pdf', exact: true }).click();
  const viewer = omar.getByRole('region', { name: 'File: appraisal.pdf' });
  await expect(viewer).toBeVisible();
  await expect(omar.getByRole('heading', { name: 'Approval path', exact: true })).toBeVisible();
  await expect(viewer.getByText('1 of 2')).toBeVisible();
  await viewer.getByRole('button', { name: 'Next file' }).click();
  await expect(omar.getByRole('region', { name: 'File: notes.txt' })).toBeVisible();
  await omar.getByRole('region', { name: 'File: notes.txt' }).press('ArrowLeft');
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Close file' }).click();
  await expect(viewer).toHaveCount(0);

  // On the full page the file takes the side panel's place, the request readable beside it;
  // Esc or a click outside the file puts the panel (requester, approvals, activity) back.
  await omar.getByRole('link', { name: 'Open the full page' }).click();
  await expect(omar).toHaveURL(/\/requests\//);
  // Approving, the request's first file is already open beside it (like the document of a memo),
  // and stays while the approver works on the request; Esc or its close button puts it away (the browser's PDF reader can keep the keyboard, so the button here).
  const first = omar.getByRole('region', { name: 'File: appraisal.pdf' });
  await expect(first).toBeVisible();
  await shot(omar, '03b-approval-preview');
  await omar.getByRole('heading', { name: 'Request details' }).click();
  await expect(first).toBeVisible();
  await first.getByRole('button', { name: 'Close file' }).click();
  await expect(first).toHaveCount(0);
  await expect(omar.getByRole('heading', { name: 'Approval path', exact: true })).toBeVisible();
  const notes = omar.getByRole('region', { name: 'Attachments' }).getByRole('button', { name: /^notes\.txt/ });
  await notes.click();
  await expect(omar.getByRole('region', { name: 'File: notes.txt' })).toBeVisible();
  await expect(omar.getByRole('heading', { name: 'Approval path', exact: true })).toHaveCount(0);
  await omar.keyboard.press('Escape');
  await expect(omar.getByRole('region', { name: 'File: notes.txt' })).toHaveCount(0);
  await expect(omar.getByRole('heading', { name: 'Approval path', exact: true })).toBeVisible();
  await notes.click();
  await expect(omar.getByRole('region', { name: 'File: notes.txt' })).toBeVisible();
  await omar.getByRole('heading', { name: 'Request details' }).click();
  await expect(omar.getByRole('region', { name: 'File: notes.txt' })).toHaveCount(0);
  await omar.goBack();
  await decide(omar, /^Approve$/);
  await expect(omar.getByText(/Manager recommendation is required/)).toBeVisible();
  await pick(omar, /Manager recommendation/, 'Strongly support');
  await shot(omar, '03-manager-decision');
  await expectAccessible(omar, 'manager decision');
  await decide(omar, /^Approve$/);
  await expect(omar.getByText(/Approved/).first()).toBeVisible();

  // HR returns it; the requester corrects and resubmits; it resumes at HR.
  const huda = await signIn(browser, 'huda', 'en');
  await openFromInbox(huda, number);
  await decide(huda, /^Return/, 'Please confirm the effective date with Finance.');
  await expect(huda.getByText(/Returned/).first()).toBeVisible();
  // The worker applies the return a moment after the decision.
  await expect
    .poll(
      async () => {
        await go(layla, '/tasks/inbox');
        await go(layla, requestPath);
        return layla.getByRole('heading', { name: 'Returned to you for changes' }).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await shot(layla, '04-returned');
  await layla.getByRole('button', { name: 'Correct and resubmit' }).click();
  await layla.getByLabel('Effective date').fill('2027-04-01');
  await layla.getByRole('button', { name: 'Resubmit' }).click();
  await expect(layla.getByText(/Resubmitted/)).toBeVisible();

  await openFromInbox(huda, number);
  await pick(huda, /New grade/, 'Grade 6');
  await huda.getByLabel('Proposed monthly salary').fill('18500');
  await shot(huda, '05-hr-decision');
  await decide(huda, /^Approve$/);
  await expect(huda.getByText(/Approved/).first()).toBeVisible();

  // Executive committee: a comment is required to approve; salary is not shown to them.
  const sara = await signIn(browser, 'sara', 'en');
  await openFromInbox(sara, number);
  await expect(sara.getByText('Proposed monthly salary')).toHaveCount(0);
  await decide(sara, /^Approve$/);
  await expect(sara.getByText(/comment is required|Add a comment/i)).toBeVisible();
  await decide(sara, /^Approve$/, 'Well deserved.');
  await expect(sara.getByText(/Approved/).first()).toBeVisible();

  // HR operations completes the follow-up task; the request closes.
  const yousef = await signIn(browser, 'yousef', 'en');
  await expect
    .poll(
      async () => {
        await go(yousef, '/tasks/todo');
        return yousef.getByRole('link', { name: /^FUL/ }).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await yousef.getByRole('link', { name: /^FUL/ }).first().click();
  await expect(yousef.getByRole('heading', { name: 'Complete this task' })).toBeVisible();
  await shot(yousef, '06-fulfilment-task');
  await expectAccessible(yousef, 'fulfilment task');
  await yousef.getByLabel('Note').fill('Record updated in the HR system.');
  await yousef.getByRole('button', { name: 'Save' }).click();
  await expect(yousef.getByText('Task completed.')).toBeVisible();

  // The worker closes the request once its follow-up work is done (event-driven, usually under a second).
  await expect
    .poll(
      async () => {
        await go(layla, '/tasks/inbox');
        await go(layla, requestPath);
        // The page renders a moment after the route changes: give it that moment before counting.
        return layla
          .locator('main')
          .getByText('Closed')
          .first()
          .waitFor({ timeout: 3000 })
          .then(() => 1)
          .catch(() => 0);
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await go(layla, requestPath);
  await expect(layla.getByRole('heading', { name: 'Follow-up work' })).toBeVisible();
  await shot(layla, '07-closed');
});

test('Arabic on a phone: fish quotation with a file, branch manager, procurement negotiates', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone layout');
  const vp = { viewport: { width: 412, height: 915 }, isMobile: true };
  const layla = await signIn(browser, 'layla', 'ar', vp);
  await openServices(layla);
  await layla.getByRole('link', { name: /^عرض سعر أسماك/ }).click();
  await expect(layla.getByLabel('الفرع')).toHaveValue('Jeddah');
  await layla.getByRole('textbox', { name: 'المورد', exact: true }).fill('صيد البحر الأحمر');
  await pick(layla, /^النوع/, 'هامور');
  await pick(layla, /^الحالة/, 'طازج (مبرد)');
  await layla.getByLabel('الكمية (كجم)').fill('100');
  await layla.getByLabel('السعر المعروض للكيلو').fill('95');
  await pick(layla, /العملة/, 'درهم إماراتي');
  await layla.getByLabel('تاريخ التوريد').fill('2027-01-10');
  await shot(layla, 'ar-01-new-request');
  await expectAccessible(layla, 'fish form, Arabic phone');
  // Picking the file on the new form uploads it in place.
  const chooser = layla.waitForEvent('filechooser');
  await layla.getByRole('button', { name: /^إضافة ملف/ }).click();
  await (await chooser).setFiles({ name: 'quote.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 quote') });
  await expect(layla).toHaveURL(/\/services\//);
  await expect(layla.getByRole('button', { name: 'quote.pdf' })).toBeVisible({ timeout: 20_000 });
  // The virus scan runs in the worker; the request can be sent once it is clean.
  await expect(layla.getByText(/Checking for viruses|جارٍ الفحص/)).toHaveCount(0, { timeout: 30_000 });
  await layla.getByRole('button', { name: 'إرسال الطلب' }).click();
  const { number } = await openSubmitted(layla);
  await shot(layla, 'ar-02-submitted');

  const omar = await signIn(browser, 'omar', 'ar', vp);
  await openFromInbox(omar, number);
  await decide(omar, /^موافقة$/);
  await expect(omar.getByText(/تمت الموافقة/).first()).toBeVisible();

  const khalid = await signIn(browser, 'khalid', 'ar', vp);
  await openFromInbox(khalid, number);
  await expect(khalid.getByText('مدخلاتك في هذه المرحلة')).toBeVisible();
  await khalid.getByLabel('السعر بعد التفاوض للكيلو').fill('88');
  await shot(khalid, 'ar-03-procurement-decision');
  await expectAccessible(khalid, 'procurement decision, Arabic phone');
  await decide(khalid, /^موافقة$/);
  await expect(khalid.getByText(/تمت الموافقة/).first()).toBeVisible();
  await shot(khalid, 'ar-04-after-decision');
});
