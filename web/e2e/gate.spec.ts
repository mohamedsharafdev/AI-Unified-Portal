import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn } from './support/portal';

/**
 * Phase 2 gate: a user completes a request from the portal to closure, with no
 * API calls made by hand. Once in English (IT equipment: two approval stages,
 * one added by the form's own value) and once in Arabic (leave: line manager).
 */

async function requestNumber(page: Page): Promise<string> {
  await page.waitForURL(/\/requests\//);
  const n = await page
    .locator('main')
    .getByText(/^REQ\d+$/)
    .first()
    .textContent();
  console.log('request number', n);
  expect(n).toMatch(/^REQ\d+$/);
  return n!;
}

/** The approver finds the request in the Inbox, opens it and approves. */
async function approveFromInbox(page: Page, number: string, labels: { inbox: RegExp; approve: RegExp; done: RegExp }) {
  await openMenuItem(page, labels.inbox);
  await expectAccessible(page, 'inbox');
  await page.getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Your decision|قرارك/ })).toBeVisible();
  await expectAccessible(page, 'approval screen');
  await page.getByRole('button', { name: labels.approve }).last().click();
  await expect(page.getByText(labels.done).first()).toBeVisible();
}

/** Waits for the worker to close the request after the final approval (event-driven, usually under a second). */
async function expectClosed(page: Page, number: string, closedLabel: RegExp, completedMenu: RegExp) {
  await expect
    .poll(
      async () => {
        await go(page, '/');
        await openMenuItem(page, completedMenu);
        // Count only once the list has loaded: on phones the drawer closes after the click, so a bare count races the fetch.
        await expect(page.getByRole('heading', { level: 1, name: completedMenu })).toBeVisible();
        await page.waitForLoadState('networkidle');
        return page.getByRole('link', { name: number }).count();
      },
      { timeout: 30_000, intervals: [500, 1000, 2000] },
    )
    .toBeGreaterThan(0);
  await page.getByRole('link', { name: number }).click();
  await expect(page.getByText(closedLabel).first()).toBeVisible();
}

test('English: IT equipment request goes through IT and Finance to closure', async ({ browser }, info) => {
  const phone = info.project.name === 'phone';
  const vp = phone ? { viewport: { width: 412, height: 915 }, isMobile: true } : {};
  const layla = await signIn(browser, 'layla', 'en', vp);
  await expectAccessible(layla, 'home');

  await openMenuItem(layla, /^Services$/);
  await layla.getByRole('link', { name: /^IT equipment request/ }).click();
  await expect(layla.getByRole('heading', { level: 1, name: 'IT equipment request' })).toBeVisible();
  await expectAccessible(layla, 'service form');

  // Smart form: "Something else" reveals and requires the description field.
  await expect(layla.getByLabel('Describe the equipment')).toHaveCount(0);
  await layla.getByRole('combobox', { name: 'Equipment' }).click();
  await layla.getByRole('option', { name: 'Something else' }).click();
  await expect(layla.getByLabel(/Describe the equipment/)).toBeVisible();

  // Submit stays off while required fields are empty, and says which ones.
  await expect(layla.getByRole('button', { name: 'Submit request' })).toBeDisabled();
  await expect(layla.locator('#submit-needs')).toContainText('Describe the equipment');

  await layla.getByLabel(/Describe the equipment/).fill('Docking station with two display outputs');
  await layla.getByLabel(/Estimated cost/).fill('7500');
  await layla.getByLabel(/Why do you need it/).fill('My current dock fails several times a day.');
  await expect(layla.getByRole('button', { name: 'Submit request' })).toBeEnabled();
  await layla.getByRole('button', { name: 'Submit request' }).click();

  await expect(layla.getByText(/Request REQ\d+ submitted/)).toBeVisible();
  const number = await requestNumber(layla);
  // A Case Workflow request shows its own state while approvers decide (Phase 4).
  await expect(layla.locator('main').getByText('Awaiting approval', { exact: true })).toBeVisible();
  await expect(layla.getByText('Finance approval')).toBeVisible(); // added because the cost is above 5,000
  await expectAccessible(layla, 'request page');

  const omar = await signIn(browser, 'omar', 'en', vp);
  await approveFromInbox(omar, number, { inbox: /Inbox/, approve: /^Approve$/, done: /^Approved$/ });

  const sara = await signIn(browser, 'sara', 'en', vp);
  await approveFromInbox(sara, number, { inbox: /Inbox/, approve: /^Approve$/, done: /^Approved$/ });

  await expectClosed(layla, number, /^Closed$/, /Completed/);
  await expectAccessible(layla, 'closed request');

  // The + in the header: the most requested services first (this one among them), then all services.
  await layla.getByRole('link', { name: 'New request' }).click();
  const popular = layla.getByRole('region', { name: 'Most requested' });
  await expect(popular.getByRole('link', { name: /IT equipment request/ })).toBeVisible();
  await expect(layla.getByRole('heading', { level: 2, name: 'All services' })).toBeVisible();
  await expectAccessible(layla, 'new request');
});

test('Arabic: leave request is approved by the line manager and closes', async ({ browser }, info) => {
  const phone = info.project.name === 'phone';
  const vp = phone ? { viewport: { width: 412, height: 915 }, isMobile: true } : {};
  const layla = await signIn(browser, 'layla', 'ar', vp);
  // Signing in opens the inbox; Home is one click away.
  await expect(layla).toHaveURL(/\/tasks\/inbox/);
  await openMenuItem(layla, /^الرئيسية$/);
  await expect(layla.getByRole('heading', { level: 1 })).toContainText(/صباح الخير|مساء الخير/);
  await expectAccessible(layla, 'home ar');

  await openMenuItem(layla, /^الخدمات$/);
  await layla.getByRole('link', { name: /^طلب إجازة/ }).click();
  await expect(layla.getByRole('heading', { level: 1, name: 'طلب إجازة' })).toBeVisible();
  await layla.getByRole('combobox', { name: 'نوع الإجازة' }).click();
  await layla.getByRole('option', { name: 'مرضية' }).click();
  await expect(layla.getByLabel('لدي شهادة طبية')).toBeVisible(); // only for sick leave
  await layla.getByLabel(/اليوم الأول/).fill('2027-01-10');
  await layla.getByLabel(/اليوم الأخير/).fill('2027-01-12');
  await expectAccessible(layla, 'service form ar');

  // Save a draft first, then continue it from the Drafts list and submit.
  await layla.getByRole('button', { name: 'حفظ كمسودة' }).click();
  await expect(layla.getByText('تم حفظ المسودة')).toBeVisible();
  await openMenuItem(layla, /المسودات/);
  await layla.getByRole('link', { name: 'مسودة' }).first().click();
  await expect(layla.getByLabel(/اليوم الأول/)).toHaveValue('2027-01-10');
  await layla.getByRole('button', { name: 'إرسال الطلب' }).click();
  await expect(layla.getByText(/تم إرسال الطلب REQ\d+/)).toBeVisible();
  const number = await requestNumber(layla);

  const omar = await signIn(browser, 'omar', 'ar', vp);
  await approveFromInbox(omar, number, { inbox: /صندوق الوارد/, approve: /^موافقة$/, done: /^تمت الموافقة$/ });

  await expectClosed(layla, number, /^مغلق$/, /المكتملة/);
  await expectAccessible(layla, 'closed request ar');
});

test('A rejected request closes with the outcome shown to the requester', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'covered on desktop; the phone project runs the two main paths');
  const layla = await signIn(browser, 'layla', 'en');
  await go(layla, '/services/system-access');
  await layla.getByRole('combobox', { name: 'System' }).click();
  await layla.getByRole('option', { name: 'CRM' }).click();
  await layla.getByRole('combobox', { name: 'Access level' }).click();
  await layla.getByRole('option', { name: 'Read only' }).click();
  await layla.getByLabel(/Reason/).fill('Customer follow-up for the Q1 campaign.');
  await layla.getByRole('button', { name: 'Submit request' }).click();
  const number = await requestNumber(layla);

  const omar = await signIn(browser, 'omar', 'en');
  await openMenuItem(omar, /Inbox/);
  await omar.getByRole('link', { name: number }).click();
  await omar.getByRole('button', { name: /^Reject$/ }).click();
  await expect(omar.getByText('A comment is required for this decision.')).toBeVisible();
  await omar.getByLabel(/Comment/).fill('Please ask your team lead to request shared access instead.');
  await omar.getByRole('button', { name: /^Reject$/ }).click();
  await expect(omar.getByText(/^Rejected$/).first()).toBeVisible();

  await expectClosed(layla, number, /^Rejected$/, /Completed/);
  await expect(layla.getByText('Please ask your team lead to request shared access instead.')).toBeVisible();
});
