import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn } from './support/portal';

/**
 * People administration in the Studio (Phase 5): the directory is connected and
 * synced, departments and heads come from it, a people admin corrects a
 * department by hand and returns it to the directory, and makes a portal group
 * that carries a role.
 */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}
const stamp = Date.now().toString(36);

test('People admin: directory, people, departments, groups', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone layout is checked by the Arabic run below');
  const omar = await signIn(browser, 'omar', 'en');
  await openMenuItem(omar, /Studio/);
  await omar
    .getByRole('link', { name: /People/ })
    .first()
    .click();
  await expect(omar.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  await expect(omar.getByText('Connected')).toBeVisible();
  await expect(omar.getByRole('link', { name: /Layla Al Mansoori/ })).toContainText('reports to Omar Haddad');
  await shot(omar, 'p01-people');
  await expectAccessible(omar, 'people');

  // Layla: Sales, manager Omar, department head Faisal (from the directory).
  await omar.getByRole('link', { name: /Layla Al Mansoori/ }).click();
  await expect(omar.getByText('"Department head" steps go to Faisal Al Harbi.')).toBeVisible();
  await shot(omar, 'p02-person');
  await expectAccessible(omar, 'person');
  // Move her to Human resources by hand, then back to what the directory says.
  await omar.getByRole('combobox', { name: /^Department/ }).click();
  await omar.getByRole('option', { name: 'Human resources' }).click();
  await omar.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(omar.getByText('"Department head" steps go to Mariam Al Qahtani.')).toBeVisible();
  await expect(omar.getByText('Set by hand').first()).toBeVisible();
  await omar.getByRole('button', { name: 'Use directory values' }).click();
  await expect(omar.getByText('"Department head" steps go to Faisal Al Harbi.')).toBeVisible();

  // Departments: the hierarchy from the directory, top to bottom; a search opens the way to a match.
  await go(omar, '/studio/departments');
  await omar.getByRole('textbox', { name: 'Find a department, code or short code' }).fill('Sales');
  await expect(omar.getByRole('link', { name: /Sales.*Head: Faisal Al Harbi/ })).toBeVisible();
  await shot(omar, 'p03-departments');
  await expectAccessible(omar, 'departments');
  await omar.getByRole('textbox', { name: 'Find a department, code or short code' }).fill('');
  const units = omar.getByRole('main').getByRole('list', { name: 'Departments' }).getByRole('link');
  const all = await units.count();
  await omar.getByRole('button', { name: 'Collapse all' }).click();
  await expect.poll(() => units.count()).toBeLessThan(all);
  await omar.getByRole('button', { name: 'Expand all' }).click();
  await omar.getByRole('link', { name: /Sales/ }).first().click();
  await expect(omar.getByRole('dialog')).toBeVisible();
  await omar.getByLabel('Name (Arabic)').fill('المبيعات');
  await omar.getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByRole('dialog')).toBeHidden();

  // A portal group with a member and a role.
  await go(omar, '/studio/groups');
  await omar.getByRole('button', { name: 'New group' }).click();
  await omar.getByRole('dialog').getByLabel('Name').fill(`Card approvers ${stamp}`);
  await omar.getByRole('button', { name: 'Create group' }).click();
  await expect(omar.getByRole('heading', { level: 1, name: `Card approvers ${stamp}` })).toBeVisible();
  await omar.getByRole('combobox', { name: 'Add a person' }).fill('Huda');
  await omar.getByRole('option', { name: /Huda Saleh/ }).click();
  await omar.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(omar.getByRole('list', { name: /1 member/ })).toContainText('Huda Saleh');
  await omar.getByRole('combobox', { name: /^Role/ }).fill('cards.approver');
  await omar.getByRole('button', { name: 'Grant' }).click();
  await expect(omar.getByRole('list', { name: 'Roles' })).toContainText('cards.approver');
  await shot(omar, 'p04-group');
  await expectAccessible(omar, 'group');
});

test('People admin in Arabic on a phone', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  const omar = await signIn(browser, 'omar', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  await go(omar, '/studio');
  await expect(omar.getByRole('heading', { name: 'الإدارة' })).toBeVisible();
  await shot(omar, 'p10-studio-ar-phone');
  await go(omar, '/studio/people');
  await expect(omar.getByRole('heading', { level: 1, name: 'الموظفون' })).toBeVisible();
  await shot(omar, 'p11-people-ar-phone');
  await expectAccessible(omar, 'people ar');
  await omar.getByRole('link', { name: /Layla Al Mansoori/ }).click();
  await expect(omar.getByText('الإدارة والمدير')).toBeVisible();
  await shot(omar, 'p12-person-ar-phone');
  await expectAccessible(omar, 'person ar');
  await go(omar, '/studio/departments');
  await expect(omar.getByRole('heading', { level: 1, name: 'الإدارات' })).toBeVisible();
  await shot(omar, 'p13-departments-ar-phone');
  await expectAccessible(omar, 'departments ar');
});
