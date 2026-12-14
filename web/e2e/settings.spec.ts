import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn, switchLanguage } from './support/portal';

/**
 * Organisation settings (Phase 5): name, logo and colour change the portal for
 * everyone; the custom domain shows its DNS check; working week and holidays save.
 * Puts everything back at the end so other tests see the default look.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const LOGO = path.join(here, '..', 'public', 'brand-mark.png');
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

test('Organisation settings change the portal for everyone, in both languages', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone' && !shots, 'phones only for the screenshots');
  const omar = await signIn(browser, 'omar', 'en', info.project.name === 'phone' ? { viewport: { width: 390, height: 844 }, isMobile: true } : {});
  await openMenuItem(omar, /Studio/);
  await omar.getByRole('link', { name: /^Organisation settings/ }).click();
  await expect(omar.getByRole('heading', { level: 1, name: 'Organisation settings' })).toBeVisible();

  // Name and logo.
  await omar.getByLabel('Portal name (English)').fill('Gulf Services');
  await omar.getByLabel('Portal name (Arabic)').fill('خدمات الخليج');
  // Enter in a field presses the card's Save.
  await omar.getByLabel('Portal name (Arabic)').press('Enter');
  await expect(
    omar
      .getByRole('link', { name: /^Gulf Services/ })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  const chooser = omar.waitForEvent('filechooser');
  await omar.getByRole('button', { name: 'Upload logo' }).click();
  await (await chooser).setFiles(LOGO);
  await expect(omar.getByRole('img', { name: 'Current logo' })).toBeVisible();

  // Colour: plum.
  await omar.getByRole('radio', { name: 'Plum' }).click();
  await expect(omar.getByRole('radio', { name: 'Plum' })).toHaveAttribute('aria-checked', 'true');
  const filled = await omar.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mantine-color-brand-7').trim());
  expect(filled.toLowerCase()).toBe('#6d3b78');

  // Or the organisation's own colour by code: a light one is darkened in its hue, and said so.
  await omar.getByRole('textbox', { name: 'Colour code' }).fill('#7dd3fc');
  await expect(omar.getByText(/This colour is light, so buttons will use #/)).toBeVisible();
  await omar.getByRole('textbox', { name: 'Colour code' }).fill('#6b21a8');
  await omar.getByRole('button', { name: 'Use this colour' }).click();
  await expect(omar.getByRole('radio', { name: 'Your colour' })).toHaveAttribute('aria-checked', 'true');
  const own = await omar.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mantine-color-brand-6').trim());
  expect(own.toLowerCase()).toBe('#6b21a8');

  // Domain: instructions for the DNS record.
  await omar.getByLabel('Your own address').fill('portal.gulf-services.example');
  await omar.getByRole('region', { name: 'Web address' }).getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByText('_portal-verify.portal.gulf-services.example')).toBeVisible();
  await omar.getByRole('button', { name: 'Check now' }).click();
  await expect(omar.getByText(/not found yet/)).toBeVisible();

  // Working week and a holiday.
  await omar.getByRole('region', { name: 'Working week' }).getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByText('Saved.').first()).toBeVisible();
  const nextYear = new Date().getUTCFullYear() + 1;
  await omar.getByLabel('Date').fill(`${nextYear}-12-02`);
  await omar.getByLabel('Name', { exact: true }).fill('National Day');
  await omar.getByRole('button', { name: 'Add holiday' }).click();
  await expect(omar.getByRole('list', { name: 'Public holidays' })).toContainText('National Day');
  await shot(omar, `s01-settings-en-${info.project.name}`);
  await expectAccessible(omar, 'settings en');

  // Everyone else sees the new name, logo and colour, in Arabic too.
  const layla = await signIn(browser, 'layla', 'ar');
  await expect(
    layla
      .getByRole('link', { name: /^خدمات الخليج/ })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await expect(layla).toHaveTitle('خدمات الخليج');
  await shot(layla, `s02-home-branded-ar-${info.project.name}`);
  await go(omar, '/studio/settings');
  await switchLanguage(omar, 'ar');
  await expect(omar.getByRole('heading', { level: 1, name: 'إعدادات الجهة' })).toBeVisible();
  await shot(omar, `s03-settings-ar-${info.project.name}`);
  await expectAccessible(omar, 'settings ar');

  // Back to the defaults.
  await switchLanguage(omar, 'en');
  await omar.getByRole('button', { name: 'Remove National Day' }).click();
  await omar.getByLabel('Your own address').fill('');
  await omar.getByRole('region', { name: 'Web address' }).getByRole('button', { name: 'Save' }).click();
  await omar.getByRole('radio', { name: 'Emerald', exact: true }).click();
  await omar.getByRole('button', { name: 'Remove', exact: true }).first().click();
  await omar.getByLabel('Portal name (English)').fill('');
  await omar.getByLabel('Portal name (Arabic)').fill('');
  await omar.getByRole('region', { name: 'Name and logo' }).getByRole('button', { name: 'Save' }).click();
  await expect(
    omar
      .getByRole('link', { name: /^Masar/ })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
});

test('Other working hours go to a department and a person, and can be removed', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough');
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/studio/settings');
  const section = omar.getByRole('region', { name: 'Other working hours' });
  await section.getByRole('button', { name: 'Add working hours' }).click();
  const dialog = omar.getByRole('dialog', { name: 'Add working hours' });
  const name = `Ramadan ${Date.now().toString(36)}`;
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('From').fill('09:00');
  await dialog.getByLabel('Until').fill('14:00');
  await dialog.getByRole('combobox', { name: 'Departments' }).click();
  await omar.getByRole('option').first().click();
  await omar.keyboard.press('Escape');
  await dialog.getByRole('combobox', { name: /^People/ }).fill('Sara');
  await omar.getByRole('option', { name: /Sara Khalil/ }).click();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Sara Khalil' })).toBeVisible();
  await expectAccessible(omar, 'other hours dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const item = section.getByRole('listitem', { name });
  await expect(item).toContainText('09:00–14:00');
  await expect(item).toContainText('Sara Khalil');
  if (shots) await item.screenshot({ path: `${shots}/s-other-hours.png` });
  await item.getByRole('button', { name: 'Remove' }).click();
  await omar.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(section.getByRole('listitem', { name })).toHaveCount(0);
});

test('Sign-in settings test the identity provider before saving', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough');
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/studio/settings');
  const section = omar.getByRole('region', { name: 'Sign-in (single sign-on)' });
  await expect(section.getByRole('textbox', { name: /^Issuer/ })).toHaveValue(/^https:\/\/localhost:8443/);
  await section.getByRole('button', { name: 'Test connection' }).click();
  await expect(section.getByText(/The provider answered with \d+ signing keys?/)).toBeVisible();
  // A provider that does not answer: told why, and Save stays off.
  await section.getByRole('textbox', { name: /^Issuer/ }).fill('https://localhost:8443/nowhere');
  await section.getByRole('button', { name: 'Test connection' }).click();
  await expect(section.getByText('The provider did not answer as expected')).toBeVisible();
  await expect(section.getByRole('button', { name: 'Save' })).toBeDisabled();
  await section.locator('#set-signin').scrollIntoViewIfNeeded();
  await shot(omar, 's20-signin');
  await expectAccessible(omar, 'sign-in settings');
});
