import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectAccessible, go, openPortal, signIn } from './support/portal';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * CTS phase B: an internal memo from the catalog to its recipient. Layla writes it (details on
 * the memo page, the Word file uploaded as the fallback to Edit in Word) and sends it; her manager
 * Omar approves it from the inbox's quick view; it gets its official number and reaches Finance,
 * whose head (Sara) has it "for action" and marks it done.
 */
test('Internal memo: write, approve from the inbox, official number, delivered for action', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the memo page is checked on the desktop');
  test.setTimeout(150_000);
  const subject = `Laptops for the new sales team ${Date.now().toString(36)}`;

  const layla = await signIn(browser, 'layla', 'en');
  await go(layla, '/services/internal-memo');
  await layla.waitForURL(/\/memos\//);
  // "From" is the author's department, locked; the number is given only when sent.
  await expect(layla.getByRole('textbox', { name: 'From' })).toHaveValue(/Sales/);
  await expect(layla.getByRole('textbox', { name: 'From' })).not.toBeEditable();
  await layla.getByRole('textbox', { name: 'Subject' }).fill(subject);
  const to = layla.getByRole('combobox', { name: /Recipient/ });
  await to.click();
  await to.fill('Finance');
  await layla.getByRole('option', { name: 'Finance' }).click();
  await layla.keyboard.press('Escape');
  await layla.locator('input[type=file]').setInputFiles(path.join(here, 'support/memo.docx'));
  await expect(layla.getByText('New version saved')).toBeVisible();
  await expectAccessible(layla, 'memo page');
  await layla.getByRole('button', { name: 'Send for approval' }).click();
  await expect(layla.getByText('Awaiting approval').first()).toBeVisible({ timeout: 15_000 });

  // The approver: one click on the row opens the memo beside the inbox, with the decision.
  const omar = await signIn(browser, 'omar', 'en');
  await expect
    .poll(
      async () => {
        await openPortal(omar);
        return omar.getByText(subject).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await omar.getByText(subject).first().click();
  const pane = omar.getByRole('complementary');
  await expect(pane.getByText('Draft', { exact: true })).toBeVisible();
  await pane.getByRole('button', { name: /^Approve$/ }).click();

  // Sent: Finance's head has it for action, under its official number.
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
  await sara.getByText(subject).first().click();
  const saraPane = sara.getByRole('complementary');
  await expect(saraPane.getByText('Sent to you for action')).toBeVisible();
  await saraPane.getByRole('button', { name: 'Mark as done' }).click();
  await expect(saraPane.getByText(/^Done on /)).toBeVisible();
});
