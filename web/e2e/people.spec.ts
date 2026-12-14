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

  // Modules and roles: a switch per role, on and off again.
  const ctsAdmin = omar.getByRole('switch', { name: 'Correspondence admin' });
  await expect(ctsAdmin).not.toBeChecked();
  await ctsAdmin.focus();
  await omar.keyboard.press('Space');
  await expect(omar.getByText('Layla Al Mansoori now has Correspondence admin')).toBeVisible();
  await expect(ctsAdmin).toBeChecked();
  await omar.locator('#roles').scrollIntoViewIfNeeded();
  await shot(omar, 'p02b-person-roles');
  await expectAccessible(omar, 'person roles');
  await ctsAdmin.focus();
  await omar.keyboard.press('Space');
  await expect(omar.getByText('Correspondence admin removed from Layla Al Mansoori')).toBeVisible();
  await expect(ctsAdmin).not.toBeChecked();
  // Access off from the header, with a reason; then back on.
  await omar.getByRole('button', { name: 'Switch access off' }).click();
  await omar
    .getByRole('dialog')
    .getByLabel(/Reason/)
    .fill('On leave until March');
  await omar.getByRole('dialog').getByRole('button', { name: 'Switch access off' }).click();
  await expect(omar.getByText('On leave until March')).toBeVisible();
  await omar.getByRole('button', { name: 'Switch access on' }).click();
  await omar.getByRole('dialog').getByRole('button', { name: 'Switch access on' }).click();
  await expect(omar.getByRole('button', { name: 'Switch access off' })).toBeVisible();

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
  await expect(omar.getByRole('heading', { name: 'الموديلات والأدوار' })).toBeVisible();
  await expect(omar.getByRole('switch', { name: 'مدير المراسلات' })).toBeVisible();
  await expect(omar.getByRole('button', { name: 'إيقاف الدخول' })).toBeVisible();
  await shot(omar, 'p12-person-ar-phone');
  await expectAccessible(omar, 'person ar');
  await go(omar, '/studio/departments');
  await expect(omar.getByRole('heading', { level: 1, name: 'الإدارات' })).toBeVisible();
  await shot(omar, 'p13-departments-ar-phone');
  await expectAccessible(omar, 'departments ar');
});

test('Profile fields map directory attributes and show on the person', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough');
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/studio/profile-fields');
  await expect(omar.getByRole('heading', { level: 1, name: 'Profile fields' })).toBeVisible();
  const label = `Mobile ${stamp}`;
  await omar.getByRole('button', { name: 'Add a field' }).click();
  const dialog = omar.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Name (English)' }).fill(label);
  await expect(dialog.getByRole('textbox', { name: 'Name in forms' })).toHaveValue(`mobile${stamp[0]!.toUpperCase()}${stamp.slice(1)}`);
  await dialog.getByRole('combobox', { name: /Directory attribute/ }).fill('mobilePhone');
  // Try it on Layla before saving: read live from the directory.
  await dialog.getByRole('combobox', { name: 'Person' }).fill('Layla');
  await omar.getByRole('option', { name: /Layla Al Mansoori/ }).click();
  await dialog.getByRole('button', { name: 'Read from the directory' }).click();
  await expect(dialog.getByText('The directory has "+971 50 111 2233" for Layla Al Mansoori.')).toBeVisible();
  await shot(omar, 'p05-profile-field');
  await expectAccessible(omar, 'profile field dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByRole('table', { name: 'Profile fields' })).toContainText(label);
  // The next sync fills it; Layla's page shows it.
  await go(omar, '/studio/people');
  await omar.getByRole('button', { name: /Sync now/ }).click();
  await expect(omar.getByText(/^Directory synced/).first()).toBeVisible({ timeout: 20_000 });
  await omar.getByRole('link', { name: /Layla Al Mansoori/ }).click();
  await expect(omar.getByText(label)).toBeVisible();
  await expect(omar.getByText('+971 50 111 2233').first()).toBeVisible();
});
