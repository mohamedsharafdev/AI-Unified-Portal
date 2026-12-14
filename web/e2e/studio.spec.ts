import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn, openServices } from './support/portal';

/**
 * Phase 4 gate, in the browser: a designer builds a new Case Workflow service in
 * the Studio screens (service, form fields, who sees what per stage, approval
 * flow), checks it and sends it for review; a publisher publishes it; an
 * employee finds it under Services (by an Arabic search word) and opens it.
 */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

const stamp = Date.now().toString(36);
const NAME = `Business cards ${stamp}`;

async function pickOption(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByLabel(label).first().click();
  await page.getByRole('option', { name: option }).first().click();
}

test('Studio: build, check, review and publish a new service; it appears under Services', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone layout is checked by the Arabic run below');
  const huda = await signIn(browser, 'huda', 'en');
  await openMenuItem(huda, /Studio/);
  await expect(huda.getByRole('heading', { level: 1, name: 'Studio' })).toBeVisible();
  await shot(huda, 's01-studio-home');
  await expectAccessible(huda, 'studio home');

  await huda.getByRole('link', { name: /Case Workflow/ }).click();
  await huda.getByRole('button', { name: 'New service' }).click();
  const dialog = huda.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: false }).first().fill(NAME);
  await dialog.getByLabel('Category').fill('Administration');
  await dialog.getByRole('button', { name: 'Start designing' }).click();

  // One guided page: details, who can request, form, approval, after approval, send for review.
  // Moving to the next step saves the step being left.
  await expect(huda.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
  await expect(huda.getByRole('navigation', { name: 'Steps to design this service' })).toBeVisible();
  await huda.getByLabel('Service name (Arabic)').fill(`بطاقات العمل ${stamp}`);
  await huda.getByLabel('Description (English)').fill('Order printed business cards.');
  await huda.getByLabel('Description (Arabic)').fill('اطلب طباعة بطاقات العمل.');
  await huda.getByLabel('Category (Arabic)').fill('الشؤون الإدارية');
  const kw = huda.getByRole('combobox', { name: 'Search words and synonyms (Arabic)' });
  await kw.fill('كروت');
  await kw.press('Enter');
  // Its own reference prefix: requests are numbered BC0000001, BC0000002, …
  await huda.getByLabel('Reference prefix').fill('bc');
  await expect(huda.getByText('Requests will be numbered like BC0000001')).toBeVisible();
  await shot(huda, 's02-service-details');
  await expectAccessible(huda, 'service details step');
  await huda.getByRole('button', { name: 'Next: Who can request' }).click();
  await expect(huda.getByRole('heading', { level: 2, name: 'Who can request' })).toBeVisible();
  await shot(huda, 's02b-service-audience');
  await huda.getByRole('button', { name: 'Next: Form' }).click();

  // Form Designer, inside the guided page.
  await expect(huda.getByRole('tab', { name: 'Fields' })).toBeVisible();
  // The palette beside the canvas; a new field opens with its settings.
  await huda.getByRole('region', { name: 'Add field' }).getByRole('button', { name: 'Number', exact: true }).click();
  await huda.getByLabel('Label (English)').fill('Number of boxes');
  await huda.getByLabel('Label (Arabic)').fill('عدد العلب');
  await huda.getByLabel('Key').fill('boxes');
  await huda.getByLabel('Key').blur();
  await huda.getByRole('switch', { name: 'Required' }).check({ force: true });
  await huda.getByLabel('Maximum', { exact: true }).fill('10');
  await shot(huda, 's03-form-designer');
  await expectAccessible(huda, 'form designer');
  await huda.getByRole('tab', { name: 'Who sees what' }).click();
  await shot(huda, 's04-form-access');
  await huda.getByRole('tab', { name: 'Preview' }).click();
  await expect(huda.getByLabel(/Number of boxes/)).toBeVisible();
  await shot(huda, 's05-form-preview');
  await huda.getByRole('button', { name: 'Next: Approval' }).click();

  // Workflow Designer: a second stage for the Procurement group, with a deadline.
  // The step offers ready approvals by name first; this service gets its own.
  await huda.getByRole('button', { name: 'This service needs a different approval: design one' }).click();
  await expect(huda.getByRole('region', { name: 'Approval flow diagram' })).toBeVisible();
  await huda.getByRole('button', { name: 'Add stage' }).click();
  await huda.getByLabel('Stage name (English)').fill('Procurement');
  await huda.getByLabel('Stage name (Arabic)').fill('المشتريات');
  await huda.getByLabel('Stage key').fill('procurement');
  await pickOption(huda, /^Approver/, /^A group$/);
  await pickOption(huda, /^Group/, /Procurement/);
  await huda.getByRole('combobox', { name: 'Deadline' }).click();
  await huda.getByRole('option', { name: 'A time for this stage only' }).click();
  await huda.getByLabel('Time to decide (working hours)').fill('8');
  await shot(huda, 's06-workflow-designer');
  await expectAccessible(huda, 'workflow designer');
  await huda.getByRole('button', { name: 'Next: After approval' }).click();
  await expect(huda.getByRole('heading', { level: 2, name: 'After approval' })).toBeVisible();
  await huda.getByRole('button', { name: 'Next: Word documents' }).click();
  await expect(huda.getByRole('button', { name: 'Add Word template' })).toBeVisible();
  await huda.getByRole('button', { name: 'Next: Review and send' }).click();

  // What goes to review, a dry run, then send. The form's new field was saved on the way.
  await huda.getByRole('button', { name: 'Run the test' }).click();
  await expect(huda.getByRole('cell', { name: 'Procurement' })).toBeVisible();
  await expect(huda.getByLabel(/Number of boxes/)).toBeVisible();
  // The designer picks who reviews it.
  await huda.getByPlaceholder('Choose who reviews it').click();
  await huda.getByRole('option', { name: /Sara Khalil/ }).click();
  const changeUrl = new URL(huda.url()).pathname + new URL(huda.url()).search;
  await huda.getByRole('button', { name: 'Send for review', exact: true }).click();
  // Sent: back on the application's page, not left in the designer.
  await huda.waitForURL(/\/studio\/apps\//);
  await go(huda, changeUrl);
  await expect(huda.getByText('Waiting for review')).toBeVisible();
  await expect(huda.getByText('No problems found. Ready for review.')).toBeVisible();
  await shot(huda, 's07-sent-for-review');
  await expectAccessible(huda, 'review step');

  // Publisher: someone else reviews and publishes.
  const sara = await signIn(browser, 'sara', 'en');
  await go(sara, changeUrl);
  await sara.getByRole('link', { name: 'Review and publish' }).click();
  await sara.getByRole('button', { name: 'Publish' }).click();
  await expect(sara.getByText('Published').first()).toBeVisible();

  // Employee: the new service is under Services, found by an Arabic search word.
  const layla = await signIn(browser, 'layla', 'ar');
  await openServices(layla);
  await expect(layla.getByRole('heading', { level: 3, name: /سير عمل الطلبات|Case Workflow/ })).toBeVisible();
  await layla.getByRole('searchbox', { name: 'البحث في الخدمات' }).fill('كروت');
  await expect(layla.getByRole('main').getByRole('link', { name: new RegExp(`^بطاقات العمل ${stamp}`) })).toBeVisible();
  await shot(layla, 's08-home-search-ar');
  await layla
    .getByRole('main')
    .getByRole('link', { name: new RegExp(`^بطاقات العمل ${stamp}`) })
    .click();
  await expect(layla.getByLabel(/عدد العلب/)).toBeVisible();
  await layla.getByLabel(/عدد العلب/).fill('2');
  await layla.getByLabel(/^التفاصيل/).fill('بطاقات باسمي ومسماي الجديد.');
  await layla.getByRole('button', { name: 'إرسال الطلب' }).click();
  await expect(layla.getByText(/تم إرسال الطلب BC\d{7}/)).toBeVisible();
});

test('Studio in Arabic on a phone: designers, flow and roles screens read right to left', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  const omar = await signIn(browser, 'omar', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  await openMenuItem(omar, /الاستوديو/);
  await shot(omar, 'p01-studio-home-ar');
  await omar
    .getByRole('link', { name: /سير عمل الطلبات|Case Workflow/ })
    .first()
    .click();
  await shot(omar, 'p02-app-ar');
  await omar.getByRole('link', { name: /طلب تغيير وظيفي/ }).click();
  await omar.getByRole('button', { name: /^(تعديل|متابعة التعديل)/ }).click();
  await omar.waitForURL(/\/design\//);
  await expect(omar.getByRole('heading', { level: 2, name: 'التفاصيل' })).toBeVisible();
  await shot(omar, 'p03-service-details-ar');
  await expectAccessible(omar, 'service details ar');
  await omar
    .getByRole('navigation', { name: 'خطوات تصميم هذه الخدمة' })
    .getByRole('button', { name: /الموافقات/ })
    .click();
  await expect(omar.getByRole('heading', { level: 2, name: 'الموافقات' })).toBeVisible();
  await shot(omar, 'p03b-service-approval-ar');
  await omar.getByRole('link', { name: /^تفاصيل التغيير/ }).click();
  await omar.waitForURL(/\/studio\/changes\/[^/]+$/);
  await omar.getByRole('button', { name: 'إضافة', exact: true }).click();
  await omar.getByRole('menuitem', { name: 'مسار موافقة منشور' }).click();
  await pickOption(omar, 'مسار موافقة', /job-change|Job change/i);
  await omar.getByRole('dialog').getByRole('button', { name: 'إنشاء' }).click();
  await expect(omar.getByRole('region', { name: 'مخطط مسار الموافقة' })).toBeVisible();
  await shot(omar, 'p04-workflow-designer-ar');
  await expectAccessible(omar, 'workflow designer ar');
  await omar.getByRole('link', { name: /^التغيير / }).click();
  await omar.waitForURL(/\/studio\/changes\/[^/]+$/);
  await omar.getByRole('button', { name: 'إضافة', exact: true }).click();
  await omar.getByRole('menuitem', { name: 'نموذج منشور' }).click();
  await pickOption(omar, 'نموذج', /job-change|Job change/i);
  await omar.getByRole('dialog').getByRole('button', { name: 'إنشاء' }).click();
  await expect(omar.getByRole('tab', { name: 'الحقول' })).toBeVisible();
  await shot(omar, 'p05-form-designer-ar');
  await expectAccessible(omar, 'form designer ar');
  await omar.getByRole('tab', { name: 'من يرى ماذا' }).click();
  await shot(omar, 'p06-form-access-ar');
  await go(omar, '/studio/roles');
  await shot(omar, 'p07-roles-ar');
  await expectAccessible(omar, 'roles ar');
  await go(omar, '/studio/audit');
  await shot(omar, 'p08-audit-ar');
  await go(omar, '/tasks/inbox');
  await shot(omar, 'p09-home-ar');
  await expectAccessible(omar, 'home ar');
});

test('A service not yet published is edited in its own change; New service refuses a key in use', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough');
  const huda = await signIn(browser, 'huda', 'en');
  const name = `Name badges ${Date.now().toString(36)}`;
  const code = name.toLowerCase().replace(/\s+/g, '-');
  await openMenuItem(huda, /Studio/);
  await huda.getByRole('link', { name: /Case Workflow/ }).click();
  await huda.getByRole('button', { name: 'New service' }).click();
  let dialog = huda.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: false }).first().fill(name);
  await dialog.getByLabel('Category').fill('Administration');
  await dialog.getByRole('button', { name: 'Start designing' }).click();
  await expect(huda.getByRole('heading', { level: 1, name })).toBeVisible();
  const changeLink = huda.getByRole('link', { name: /^Change details \(CR-/ });
  const ref = /CR-[0-9A-Z]+/.exec((await changeLink.textContent())!)![0];
  const editorUrl = huda.url();

  // Back on the services list, the unpublished service's page sends the designer back to the same change.
  await openMenuItem(huda, /Studio/);
  await huda.getByRole('link', { name: /Case Workflow/ }).click();
  await huda.getByRole('link', { name: code, exact: true }).click();
  const cont = huda.getByRole('button', { name: `Continue editing (${ref})` });
  await expect(cont).toBeVisible();
  await cont.click();
  await expect(huda).toHaveURL(editorUrl);

  // Starting another "New service" with the same key is refused before anything is created.
  await openMenuItem(huda, /Studio/);
  await huda.getByRole('link', { name: /Case Workflow/ }).click();
  await huda.getByRole('button', { name: 'New service' }).click();
  dialog = huda.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: false }).first().fill(name);
  await dialog.getByLabel('Category').fill('Administration');
  await expect(dialog.getByText(`A service with the key ${code} already exists.`, { exact: false })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Start designing' })).toBeDisabled();
});

test('Shared library: a named deadline is made once and picked by name on a stage', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough');
  const omar = await signIn(browser, 'omar', 'en');
  const name = `Quick ${Date.now().toString(36)}`;
  await go(omar, '/studio/scenarios?tab=deadlines');
  await expect(omar.getByRole('heading', { level: 1, name: 'Shared library' })).toBeVisible();
  await omar.getByRole('button', { name: 'New deadline' }).click();
  const dialog = omar.getByRole('dialog');
  await dialog.getByLabel('Name (English)').fill(name);
  await dialog.getByLabel('Time to decide').fill('6');
  await dialog.getByLabel('Warn at').fill('60');
  await dialog.getByRole('switch', { name: /Remind again while it is late/ }).click();
  await dialog.getByLabel('Every').fill('2');
  await dialog.getByLabel('How many times').fill('3');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const card = omar.getByRole('region', { name });
  await expect(card).toContainText('6 working hours');
  await expect(card).toContainText('60% of the time');
  await expect(card).toContainText('Nobody (reminder only)');
  await expect(card).toContainText('Every 2 h, up to 3 times');

  // Deadlines by priority: Critical takes it; then back to none, so other tests keep their timing.
  const byPriority = omar.getByRole('region', { name: 'Deadlines by priority' });
  await byPriority.getByRole('combobox', { name: '1 · Critical' }).click();
  await omar.getByRole('option', { name: new RegExp(name) }).click();
  await byPriority.getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByText('Deadlines by priority saved')).toBeVisible();
  await go(omar, '/studio');
  await go(omar, '/studio/scenarios?tab=deadlines');
  await expect(byPriority.getByRole('combobox', { name: '1 · Critical' })).toHaveValue(new RegExp(name));
  await expectAccessible(omar, 'library deadlines');
  await byPriority.getByRole('combobox', { name: '1 · Critical' }).click();
  await omar.getByRole('option', { name: 'No deadline' }).click();
  await byPriority.getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByText('Deadlines by priority saved').last()).toBeVisible();
  await expect(byPriority.getByRole('combobox', { name: '1 · Critical' })).toHaveValue('No deadline');

  // A designer picks it by name for a stage of a new service's approval.
  const huda = await signIn(browser, 'huda', 'en');
  await openMenuItem(huda, /Studio/);
  await huda.getByRole('link', { name: /Case Workflow/ }).click();
  await huda.getByRole('button', { name: 'New service' }).click();
  const d = huda.getByRole('dialog');
  await d
    .getByLabel('Name', { exact: false })
    .first()
    .fill(`Badges ${Date.now().toString(36)}`);
  await d.getByLabel('Category').fill('Administration');
  await d.getByRole('button', { name: 'Start designing' }).click();
  await huda.getByLabel(/Reference prefix/).fill('bd');
  for (const n of ['Next: Who can request', 'Next: Form', 'Next: Approval']) await huda.getByRole('button', { name: n }).click();
  await expect(huda.getByPlaceholder('Search by name')).toBeVisible();
  await expectAccessible(huda, 'approval pick by name');
  await huda.getByRole('button', { name: 'This service needs a different approval: design one' }).click();
  await huda.getByRole('combobox', { name: 'Deadline' }).click();
  await huda.getByRole('option', { name: new RegExp(`^${name}`) }).click();
  await expect(huda.getByText(/From the shared library/)).toBeVisible();
  await expect(huda.getByLabel('Time to decide (working hours)')).toHaveCount(0);
});
