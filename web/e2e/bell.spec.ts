import { expect, test } from '@playwright/test';
import { expectAccessible, go, signIn } from './support/portal';

/** The bell: unread is kept on the server, opening a note reads it, Mark all as read clears the number. */
test('Bell: reading notes lowers the number, Mark all as read clears it', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the same panel on a phone');
  const sara = await signIn(browser, 'sara', 'en');
  await go(sara, '/tasks/inbox');
  const bell = sara.getByRole('button', { name: /^Notifications/ });
  const newCount = async () => Number((await bell.getAttribute('aria-label'))?.match(/(\d+) new/)?.[1] ?? 0);
  await expect(bell).toBeVisible();
  await expect.poll(async () => (await bell.getAttribute('aria-label')) ?? '').toContain('Notifications');

  await bell.click();
  await expect(sara.getByText(/^Unread/)).toBeVisible();
  await expectAccessible(sara, 'bell');
  const before = await newCount();
  const unreadRequest = sara.locator('[data-unread] button', { hasText: /Assigned to you|needs your decision/ }).first();
  if (before > 0 && (await unreadRequest.count())) {
    await unreadRequest.click();
    await expect(sara).toHaveURL(/\/requests\//);
    await expect.poll(newCount).toBeLessThan(before);
    await bell.click();
  }

  // Unread only, then everything read: the number goes.
  await sara.getByText(/^Unread/).click();
  if (await sara.getByRole('button', { name: 'Mark all as read' }).count()) await sara.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(sara.getByText('You are all caught up.')).toBeVisible();
  await expect.poll(newCount).toBe(0);
});
