import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, signIn } from './support/portal';

/** Notification templates in the Studio (Phase 5): the default Case Workflow set, editing in both languages, preview, the delivery log. */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

test('Notifications: default set, edit, preview, sent messages', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone layout is checked below');
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/studio');
  await omar.getByRole('link', { name: /Notifications/ }).click();
  await expect(omar.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  await expect(omar.getByRole('link', { name: /Request rejected/ })).toBeVisible();
  // Each module's default messages: the missing ones are added once (Correspondence's among them).
  await omar.getByRole('button', { name: 'Add missing defaults' }).click();
  await expect(omar.getByText(/default messages? added|Every default message is already here/).first()).toBeVisible();
  await expect(omar.getByRole('link', { name: /Memo approval needed/ }).first()).toBeVisible();
  await omar.getByRole('button', { name: 'Add missing defaults' }).click();
  await expect(omar.getByText('Every default message is already here').first()).toBeVisible();
  await shot(omar, 'n01-notifications');
  await expectAccessible(omar, 'notifications');
  await omar.getByRole('link', { name: /Request rejected/ }).click();
  await expect(omar.getByLabel('Only if (optional)')).toHaveValue("outcome == 'rejected'");
  await omar.getByText('العربية', { exact: true }).last().click();
  await expect(omar.getByLabel('Subject')).toHaveValue(/تم رفض طلبك/);
  await omar.getByRole('button', { name: 'Preview' }).click();
  await expect(omar.getByText('تم رفض طلبك CW-2026-000123')).toBeVisible();
  await shot(omar, 'n02-notification-editor');
  await expectAccessible(omar, 'notification editor');
  await omar.getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByText('Notification saved').first()).toBeVisible();
  await go(omar, '/studio/notifications?tab=log');
  await expect(omar.getByRole('tab', { name: 'Sent messages', selected: true })).toBeVisible();
});

test('Notifications in Arabic on a phone', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  const omar = await signIn(browser, 'omar', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  await go(omar, '/studio/notifications');
  await expect(omar.getByRole('heading', { level: 1, name: 'الإشعارات' })).toBeVisible();
  await shot(omar, 'n10-notifications-ar-phone');
  await expectAccessible(omar, 'notifications ar');
  await omar.getByRole('link', { name: /تم رفض الطلب/ }).click();
  await expect(omar.getByRole('heading', { name: 'متى ولمن' })).toBeVisible();
  await shot(omar, 'n11-editor-ar-phone');
  await expectAccessible(omar, 'notification editor ar');
});
