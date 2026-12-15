import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectAccessible, go, openPortal, signIn } from './support/portal';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * CTS phase B: an internal memo from the catalog to its recipient. Layla writes it (details on
 * the memo page, the Word file uploaded as the fallback to Edit in Word) and sends it; her manager
 * Omar previews it beside the inbox and approves it on the memo page, then the head of Sales; it gets its official number
 * and reaches Finance, whose head (Sara) has it "for action" and marks it done.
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
  await layla.locator('input[type=file][accept*=".docx"]').setInputFiles(path.join(here, 'support/memo.docx'));
  await expect(layla.getByText('New version saved')).toBeVisible();
  await expectAccessible(layla, 'memo page');
  // The memo's approval workflow from the Studio, then start it.
  await layla.getByRole('combobox', { name: 'Workflow' }).click();
  await layla.getByRole('option', { name: /^Memo approval/ }).click();
  await layla.getByRole('button', { name: 'Start workflow' }).click();
  // Sent: back on her home page.
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  // The approver: one click on the row shows only the memo beside the inbox; the decision is on the memo page.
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
  // Sent: it carries its official reference from the first approver on.
  await expect(pane.getByText(/^SAL\/\d{4}\/\d{4}$/)).toBeVisible();
  await expect(pane.getByRole('region', { name: 'The memo as it will be sent' })).toBeVisible();
  await expect(pane.getByRole('button', { name: /^Approve$/ })).toHaveCount(0);
  await pane.getByRole('link', { name: 'Open the memo' }).click();
  await omar.waitForURL(/\/memos\//);
  // The decision is one bar at the foot of the memo; the path above marks the step it is on.
  await expect(omar.getByRole('listitem').and(omar.locator('[aria-current="step"]'))).toContainText('Line manager');
  await omar.getByRole('button', { name: /^Approve$/ }).click();
  // Decided: back on the inbox, and the quick view of that memo is gone with it.
  await expect(omar).toHaveURL(/\/tasks\/inbox(\?tenant=demo)?$/);

  // Then the head of Sales (Faisal), from the memo page.
  const faisal = await signIn(browser, 'faisal', 'en');
  await expect
    .poll(
      async () => {
        await openPortal(faisal);
        return faisal.getByText(subject).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await faisal.getByText(subject).first().dblclick();
  await faisal.waitForURL(/\/memos\//);
  await expect(faisal.locator('[aria-current="step"]').first()).toContainText('Head of department');
  await faisal.getByRole('button', { name: 'Visual tracking' }).click();
  const tracking = faisal.getByRole('dialog');
  await expect(tracking.getByText('Approve', { exact: false }).first()).toBeVisible();
  await expect(tracking.locator('article[aria-current="step"]')).toContainText('Faisal');
  await faisal.keyboard.press('Escape');
  await faisal.getByRole('button', { name: /^Approve$/ }).click();
  await expect(faisal.getByRole('button', { name: /^Approve$/ })).toHaveCount(0);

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
  // Search finds the memo by its official reference, part of it being enough.
  const reference = (await row.getByText(/^SAL\/\d{4}\/\d{4}$/).textContent())!;
  await go(sara, `/search?q=${encodeURIComponent(reference.slice(4))}`);
  await expect(sara.getByRole('main').getByRole('link', { name: reference }).first()).toBeVisible();
  await openPortal(sara);
  await sara.getByText(subject).first().click();
  const saraPane = sara.getByRole('complementary');
  await expect(saraPane.getByText(/^SAL\/\d{4}\/\d{4}$/)).toBeVisible();
  await saraPane.getByRole('link', { name: 'Open the memo' }).click();
  await sara.waitForURL(/\/memos\//);
  await expect(sara.getByText('Sent to you for action')).toBeVisible();
  await sara.getByRole('button', { name: 'Mark as done' }).click();
  // Marked done: back where she came from, not left on the memo.
  await expect(sara).toHaveURL(/\/tasks\/inbox(\?tenant=demo)?$/);
});
