import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { go, openPortal, signIn } from './support/portal';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Sending and receiving without an approval workflow, and the round trip of a return: the memo
 * reaches each person in their inbox under its reference, and every action brings the person
 * back to the page they came from.
 */
test('a memo transferred without a workflow reaches the person, and a returned memo goes back for approval', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the memo page is checked on the desktop');
  test.setTimeout(170_000);
  const stamp = Date.now().toString(36);

  // 1. Transfer: Layla sends a memo straight to Sara, for action.
  const layla = await signIn(browser, 'layla', 'en');
  // Started from her home page with the header's New memo button: every action brings her back there.
  await go(layla, '/tasks/inbox');
  await layla.getByRole('button', { name: 'New memo' }).click();
  await layla.waitForURL(/\/memos\//);
  const subject = `Meeting room booking rules ${stamp}`;
  await layla.getByRole('textbox', { name: 'Subject' }).fill(subject);
  const to = layla.getByRole('combobox', { name: /Recipient/ });
  await to.click();
  await to.fill('Finance');
  await layla.getByRole('option', { name: 'Finance' }).click();
  await layla.keyboard.press('Escape');
  await layla.getByRole('button', { name: 'Transfer', exact: true }).click();
  const dialog = layla.getByRole('dialog');
  const people = dialog.getByRole('combobox', { name: 'Transfer to' });
  await people.fill('Sara');
  await layla.getByRole('option', { name: /Sara Khalil/ }).click();
  await dialog.getByRole('textbox', { name: 'Comment' }).fill('Please share with your team.');
  await dialog.getByRole('button', { name: 'Save' }).click();
  // Back where she came from.
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  const sara = await signIn(browser, 'sara', 'en');
  await expect
    .poll(
      async () => {
        await openPortal(sara);
        return sara.getByText(subject).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const row = sara.getByRole('row').filter({ hasText: subject });
  await expect(row.getByText(/^SAL\/\d{4}\/\d{4}$/)).toBeVisible();
  await expect(row.getByText('For action')).toBeVisible();

  // 2. Return and send again: Omar returns a memo, Layla sends it again from the bar under it.
  const returned = `Projectors for meeting rooms ${stamp}`;
  await layla.getByRole('button', { name: 'New memo' }).click();
  await layla.waitForURL(/\/memos\//);
  const memoPath = new URL(layla.url()).pathname;
  await layla.getByRole('textbox', { name: 'Subject' }).fill(returned);
  await to.click();
  await to.fill('Finance');
  await layla.getByRole('option', { name: 'Finance' }).click();
  await layla.keyboard.press('Escape');
  await layla.locator('input[type=file][accept*=".docx"]').setInputFiles(path.join(here, 'support/memo.docx'));
  await expect(layla.getByText('New version saved')).toBeVisible();
  await layla.getByRole('combobox', { name: 'Workflow' }).click();
  await layla.getByRole('option', { name: /^Memo approval/ }).click();
  await layla.getByRole('button', { name: 'Start workflow' }).click();
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  const omar = await signIn(browser, 'omar', 'en');
  await expect
    .poll(
      async () => {
        await openPortal(omar);
        return omar.getByText(returned).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await go(omar, memoPath);
  await omar.getByRole('button', { name: 'Return', exact: true }).click();
  await omar.getByRole('textbox', { name: /Comment/ }).fill('Please add the room numbers.');
  await omar.locator('[data-action=return]').getByRole('button', { name: 'Return', exact: true }).click();
  await expect(omar.getByRole('button', { name: 'Return', exact: true })).toHaveCount(0, { timeout: 15_000 });

  await go(layla, memoPath);
  const again = layla.getByRole('button', { name: 'Send again for approval' });
  await expect(again).toBeVisible({ timeout: 20_000 });
  await again.click();
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });
  await expect
    .poll(
      async () => {
        await openPortal(omar);
        return omar.getByText(returned).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
});
