import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectAccessible, go, openPortal, signIn } from './support/portal';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS_DIR;

/**
 * The memo's record: Layla sends a memo with Sara in CC. It is unread for Omar until he opens it;
 * he returns it with a comment, then approves the second round and sends a copy to Huda. Sara
 * (CC) follows it all along without acting. The tracking shows both rounds, the comment, the CC
 * beside each stage and the copy; a card opens its full record. The toolbar flags, stars and shows
 * the QR code.
 */
test('Every action stays on the memo record; CC follows it; unread work is marked', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone check is the Arabic test below');
  test.setTimeout(180_000);
  const subject = `Training budget for Q1 ${Date.now().toString(36)}`;

  const layla = await signIn(browser, 'layla', 'en');
  await layla.getByRole('button', { name: 'New memo' }).click();
  await layla.waitForURL(/\/memos\//);
  const memoPath = new URL(layla.url()).pathname;
  await layla.getByRole('textbox', { name: 'Subject' }).fill(subject);
  const to = layla.getByRole('combobox', { name: /Recipient/ });
  await to.click();
  await to.fill('Finance');
  await layla.getByRole('option', { name: 'Finance' }).click();
  await layla.keyboard.press('Escape');
  const cc = layla.getByRole('combobox', { name: /^CC/ });
  await cc.click();
  await cc.fill('Sara');
  await layla.getByRole('option', { name: /Sara Khalil/ }).click();
  await layla.keyboard.press('Escape');
  await layla.locator('input[type=file][accept*=".docx"]').setInputFiles(path.join(here, 'support/memo.docx'));
  await expect(layla.getByText('New version saved')).toBeVisible();
  // A draft is cancelled, not completed.
  await expect(layla.getByRole('button', { name: 'Complete' })).toHaveCount(0);
  await expect(layla.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await layla.getByRole('combobox', { name: 'Workflow' }).click();
  await layla.getByRole('option', { name: /^Memo approval/ }).click();
  await layla.getByRole('button', { name: 'Start workflow' }).click();
  // Straight back to Self portal.
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  // Omar has it unread, with its official reference already.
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
  const row = omar.getByRole('row').filter({ hasText: subject });
  await expect(row.getByRole('img', { name: 'Unread' })).toBeVisible();
  await expect(row.getByText(/^SAL\/\d{4}\/\d{4}$/)).toBeVisible();
  if (shots) await omar.screenshot({ path: `${shots}/r01-inbox-unread.png` });
  await go(omar, memoPath);
  // Assigning to someone else is for memos sent without a workflow.
  await expect(omar.getByRole('button', { name: 'Assign', exact: true })).toHaveCount(0);
  // Linking other memos or cases is the author's.
  await expect(omar.getByRole('button', { name: 'Link memo or case' })).toHaveCount(0);
  await omar.getByRole('button', { name: 'Return', exact: true }).click();
  await omar.getByRole('textbox', { name: /Comment/ }).fill('Add the cost per person.');
  await omar.locator('[data-action=return]').getByRole('button', { name: 'Return', exact: true }).click();
  await omar.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });
  // Opened: no longer unread.
  await expect(omar.getByRole('row').filter({ hasText: subject })).toHaveCount(0);

  await go(layla, memoPath);
  const again = layla.getByRole('button', { name: 'Send again for approval' });
  await expect(again).toBeVisible({ timeout: 20_000 });
  await again.click();
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  // Second round: a copy to Huda, then approve.
  await expect
    .poll(
      async () => {
        await go(omar, memoPath);
        return omar.getByRole('button', { name: /^Approve$/ }).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await omar.getByRole('button', { name: 'More', exact: true }).last().click();
  await omar.getByRole('menuitem', { name: 'Send a copy' }).click();
  const copyBox = omar.locator('[data-action=copy]');
  const people = copyBox.getByRole('combobox', { name: 'People' });
  await people.fill('Huda');
  await omar.getByRole('option', { name: /Huda Saleh/ }).click();
  await copyBox.getByRole('textbox', { name: 'Comment' }).fill('For HR planning.');
  await copyBox.getByRole('button', { name: 'Send a copy' }).click();
  await expect(omar.getByText('Copy sent')).toBeVisible();
  await omar.getByRole('button', { name: /^Approve$/ }).click();
  await omar.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  // Sara in CC reads the memo and its tracking while it is still being approved.
  const sara = await signIn(browser, 'sara', 'en');
  await go(sara, memoPath);
  await expect(sara.getByText(subject).first()).toBeVisible();
  await expect(sara.getByRole('button', { name: /^Approve$/ })).toHaveCount(0);

  // The author's tracking: both rounds, the comment, CC beside each stage, the copy.
  await go(layla, memoPath);
  await layla.getByRole('button', { name: 'Visual tracking' }).click();
  const tracking = layla.getByRole('dialog', { name: /Visual tracking/ });
  await expect(tracking.getByText(/Round 1/).first()).toBeVisible();
  await expect(tracking.getByText(/Round 2/).first()).toBeVisible();
  await expect(tracking.getByText('«Add the cost per person.»')).toBeVisible();
  await expect(tracking.getByText('In copy, for information only').first()).toBeVisible();
  await expect(tracking.getByText('Copy for information').first()).toBeVisible();
  await expect(tracking.getByText('«For HR planning.»')).toBeVisible();
  // Every signature, with who, for whom, the stage and when.
  await expect(tracking.getByRole('region', { name: 'Signature history' }).getByRole('row')).toHaveCount(2);
  if (shots) await layla.screenshot({ path: `${shots}/r02-tracking.png` });
  await expectAccessible(layla, 'memo tracking');
  // A card opens its whole record: purpose, received, opened, decision, by whom, comment.
  await tracking
    .getByRole('button', { name: /Omar Haddad/ })
    .first()
    .click();
  const record = layla.getByRole('dialog', { name: 'Omar Haddad' });
  await expect(record.getByText('Opened')).toBeVisible();
  await expect(record.getByText('For approval')).toBeVisible();
  await expect(record.getByText('Add the cost per person.')).toBeVisible();
  if (shots) await layla.screenshot({ path: `${shots}/r03-record.png` });
  await layla.keyboard.press('Escape');
  await layla.keyboard.press('Escape');

  // The toolbar: follow up and favourite stay on; the QR code is there once sent.
  const tools = layla.getByRole('toolbar', { name: 'Memo tools' });
  await tools.getByRole('button', { name: 'Follow up' }).click();
  await expect(tools.getByRole('button', { name: 'Stop following up' })).toHaveAttribute('aria-pressed', 'true');
  await tools.getByRole('button', { name: 'Add to favourites' }).click();
  await expect(tools.getByRole('button', { name: 'Remove from favourites' })).toBeVisible();
  // Kept on the server: leave the memo and come back.
  await go(layla, '/tasks/inbox');
  await go(layla, memoPath);
  await expect(tools.getByRole('button', { name: 'Stop following up' })).toBeVisible();
  await expect(tools.getByRole('button', { name: 'Remove from favourites' })).toBeVisible();
  await tools.getByRole('button', { name: 'QR code' }).click();
  // The verification code belongs to the approved memo: while it is still in approval, the panel says so.
  await expect(layla.getByText('The QR code is given when the memo is sent.')).toBeVisible();
  if (shots) await layla.screenshot({ path: `${shots}/r04-qr.png` });
  await layla.keyboard.press('Escape');
  await tools.getByRole('button', { name: 'Download' }).click();
  await expect(layla.getByRole('menuitem', { name: 'The memo and all attachments (zip)' })).toBeVisible();
  const download = layla.waitForEvent('download');
  await layla.getByRole('menuitem', { name: 'The memo and all attachments (zip)' }).click();
  expect((await download).suggestedFilename()).toMatch(/^SAL-\d{4}-\d{4}\.zip$/);
});

test('Arabic on a phone: the memo record reads right to left', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  const layla = await signIn(browser, 'layla', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  // Her latest memo with a record (made by the desktop test or earlier ones).
  await go(layla, '/tasks/open');
  // A memo opens from its request link (the request page hands over to the memo page).
  const memo = layla.locator('main a[href^="/requests/"]').filter({ hasText: /SAL\// }).first();
  await go(layla, (await memo.getAttribute('href')) ?? '');
  await layla.waitForURL(/\/memos\//);
  await expect(layla.getByRole('toolbar', { name: 'أدوات المذكرة' })).toBeVisible();
  await layla.getByRole('button', { name: 'التتبع المرئي' }).click();
  await expect(layla.getByRole('dialog').first()).toBeVisible();
  if (shots) await layla.screenshot({ path: `${shots}/r05-tracking-phone-ar.png` });
  await expectAccessible(layla, 'memo tracking phone');
});
