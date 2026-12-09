import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn } from './support/portal';

/**
 * Phase 4 gate, in the browser: a designer builds a new Case Workflow service in
 * the Studio screens (service, form fields, who sees what per stage, approval
 * flow), checks it and sends it for review; a publisher publishes it; an
 * employee finds it on Home (by an Arabic search word) and opens it.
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

test('Studio: build, check, review and publish a new service; it appears on Home', async ({ browser }, info) => {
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
  await dialog.getByRole('button', { name: 'Create' }).click();

  // Service editor
  await expect(huda.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
  await huda.getByLabel('Service name (Arabic)').fill(`بطاقات العمل ${stamp}`);
  await huda.getByLabel('Description (English)').fill('Order printed business cards.');
  await huda.getByLabel('Description (Arabic)').fill('اطلب طباعة بطاقات العمل.');
  await huda.getByLabel('Category (Arabic)').fill('الشؤون الإدارية');
  const kw = huda.getByRole('combobox', { name: 'Search words and synonyms (Arabic)' });
  await kw.fill('كروت');
  await kw.press('Enter');
  await shot(huda, 's02-service-editor');
  await expectAccessible(huda, 'service editor');
  await huda.getByRole('button', { name: 'Save draft' }).click();
  await expect(huda.getByRole('button', { name: 'Save draft' })).toBeDisabled();

  // Form Designer: add a number field, make it required, hide it from the requester until the manager stage? No: keep it for the requester.
  await huda.getByRole('link', { name: /^Change / }).click();
  const formRow = huda.getByRole('listitem').filter({ hasText: `${stampCode()}-form` });
  await formRow.getByRole('link', { name: 'Edit' }).click();
  await expect(huda.getByRole('tab', { name: 'Fields' })).toBeVisible();
  await huda.getByRole('button', { name: 'Add field' }).click();
  await huda.getByRole('menuitem', { name: 'Number' }).click();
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
  await huda.getByRole('button', { name: 'Save draft' }).click();
  await expect(huda.getByRole('button', { name: 'Save draft' })).toBeDisabled();

  // Workflow Designer: a second stage for the Procurement group, with a deadline.
  await huda.getByRole('link', { name: /^Change / }).click();
  const flowRow = huda.getByRole('listitem').filter({ hasText: `${stampCode()}-flow` });
  await flowRow.getByRole('link', { name: 'Edit' }).click();
  await expect(huda.getByRole('region', { name: 'Approval flow diagram' })).toBeVisible();
  await huda.getByRole('button', { name: 'Add stage' }).click();
  await huda.getByLabel('Stage name (English)').fill('Procurement');
  await huda.getByLabel('Stage name (Arabic)').fill('المشتريات');
  await huda.getByLabel('Stage key').fill('procurement');
  await pickOption(huda, /^Approver/, /^A group$/);
  await pickOption(huda, /^Group/, /Procurement/);
  await huda.getByLabel('Time to decide (working hours)').fill('8');
  await shot(huda, 's06-workflow-designer');
  await expectAccessible(huda, 'workflow designer');
  await huda.getByRole('button', { name: 'Save draft' }).click();
  await expect(huda.getByRole('button', { name: 'Save draft' })).toBeDisabled();

  // Check, test run, send for review.
  await huda.getByRole('link', { name: /^Change / }).click();
  await huda.getByRole('button', { name: 'Check' }).click();
  await expect(huda.getByText('No problems found. Ready for review.')).toBeVisible();
  await huda.getByRole('button', { name: 'Run the test' }).click();
  await expect(huda.getByRole('cell', { name: 'Procurement' })).toBeVisible();
  await shot(huda, 's07-change-checked');
  await expectAccessible(huda, 'change page');
  await huda.getByRole('button', { name: 'Send for review' }).click();
  await expect(huda.getByText('In review').first()).toBeVisible();
  const changeUrl = new URL(huda.url()).pathname;

  // Publisher: someone else reviews and publishes.
  const sara = await signIn(browser, 'sara', 'en');
  await go(sara, changeUrl);
  await sara.getByRole('button', { name: 'Publish' }).click();
  await expect(sara.getByText('Published').first()).toBeVisible();

  // Employee: the new service is on Home, found by an Arabic search word.
  const layla = await signIn(browser, 'layla', 'ar');
  await expect(layla.getByRole('heading', { level: 3, name: /سير عمل الطلبات|Case Workflow/ })).toBeVisible();
  await layla.getByRole('searchbox', { name: 'البحث في الخدمات' }).fill('كروت');
  await expect(layla.getByRole('link', { name: new RegExp(`بطاقات العمل ${stamp}`) })).toBeVisible();
  await shot(layla, 's08-home-search-ar');
  await layla.getByRole('link', { name: new RegExp(`بطاقات العمل ${stamp}`) }).click();
  await expect(layla.getByLabel(/عدد العلب/)).toBeVisible();
});

function stampCode() {
  return `business-cards-${stamp}`;
}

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
  await omar.getByRole('button', { name: 'تعديل' }).click();
  await omar.waitForURL(/\/service\//);
  await expect(omar.getByRole('heading', { level: 2, name: 'الاسم والوصف' })).toBeVisible();
  await shot(omar, 'p03-service-editor-ar');
  await expectAccessible(omar, 'service editor ar');
  await omar.getByRole('link', { name: /^التغيير / }).click();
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
  await go(omar, '/');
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
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(huda.getByRole('heading', { level: 1, name })).toBeVisible();
  const changeLink = huda.getByRole('link', { name: /^Change CR-/ });
  const ref = (await changeLink.textContent())!.replace('Change ', '').trim();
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
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();
});
