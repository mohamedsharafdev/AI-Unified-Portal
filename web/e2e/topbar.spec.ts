import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, signIn } from './support/portal';

/**
 * The top bar's "New": one click writes a memo, the arrow lists every way to start (a memo,
 * any service, the services you use most) and delegation. On phones the same menu sits behind
 * a + button. The account shows whether your approvals are delegated right now.
 */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
}

test('New opens every way to start, in English and Arabic', async ({ browser }, info) => {
  const phone = info.project.name === 'phone';
  for (const lang of ['en', 'ar'] as const) {
    const layla = await signIn(browser, 'layla', lang);
    await go(layla, '/tasks/completed');
    const open = phone
      ? layla.getByRole('button', { name: lang === 'en' ? 'New' : 'جديد', exact: true })
      : layla.getByRole('button', { name: lang === 'en' ? 'More ways to start' : 'طرق أخرى للبدء' });
    await open.click();
    const menu = layla.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: lang === 'en' ? /New memo/ : /مذكرة جديدة/ })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: lang === 'en' ? /Request a service/ : /اطلب خدمة/ })).toBeVisible();
    await shot(layla, `t01-new-menu-${lang}-${info.project.name}`);
    await expectAccessible(layla, `new menu ${lang}`);
    await menu.getByRole('menuitem', { name: lang === 'en' ? /Request a service/ : /اطلب خدمة/ }).click();
    await layla.waitForURL(/\/services$/);
    await layla.context().close();
  }
});

test('New memo starts a memo from any page', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone menu is covered above');
  const layla = await signIn(browser, 'layla', 'en');
  await go(layla, '/tasks/completed');
  await layla.getByRole('button', { name: 'New memo' }).click();
  await layla.waitForURL(/\/memos?\//);
});

test('The account shows a delegation in force, and it goes when revoked', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough for the flow');
  const huda = await signIn(browser, 'huda', 'en');
  await go(huda, '/delegation');
  await huda.getByRole('combobox', { name: /^Delegate to/ }).fill('Yousef');
  await huda.getByRole('option', { name: /Yousef Rahman/ }).click();
  await huda.getByRole('button', { name: 'Create delegation' }).click();
  await expect(huda.getByText('Delegation created')).toBeVisible();

  await go(huda, '/tasks/inbox');
  const profile = huda.getByRole('button', { name: 'Profile' });
  await expect(profile).toHaveAccessibleDescription('Your approvals are delegated');
  await profile.click();
  const note = huda.getByRole('dialog', { name: 'Profile' }).getByRole('link', { name: /Your approvals go to Yousef Rahman until/ });
  await expect(note).toBeVisible();
  await shot(huda, 't02-delegated-account');
  await note.click();
  await huda.waitForURL(/\/delegation$/);

  // Revoke every live delegation Huda gave, so the next run starts clean.
  const given = huda.getByRole('region', { name: 'Delegations you gave' });
  await expect(given.getByRole('button', { name: 'Revoke' }).first()).toBeVisible();
  while ((await given.getByRole('button', { name: 'Revoke' }).count()) > 0) {
    await given.getByRole('button', { name: 'Revoke' }).first().click();
    await huda.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
    await expect(huda.getByText('Delegation revoked').first()).toBeVisible();
    await huda.waitForTimeout(300);
  }
  await go(huda, '/tasks/inbox');
  await expect(huda.getByRole('button', { name: 'Profile' })).not.toHaveAccessibleDescription('Your approvals are delegated');
});
