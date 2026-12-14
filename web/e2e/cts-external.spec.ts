import { expect, type Page, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectAccessible, go, openPortal, signIn } from './support/portal';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}
const stamp = Date.now().toString(36);

async function waitInInbox(page: Page, text: string) {
  await expect
    .poll(
      async () => {
        await openPortal(page);
        return page.getByText(text).count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
}

/**
 * External correspondence: the correspondence admin keeps the external parties; the incoming mail
 * clerk registers a letter from a ministry (IN reference, straight to the recipient); an author
 * writes an outgoing memo to a party (OUT reference after approval) and records how it went out.
 */
test('External parties and incoming letters', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the phone layout is checked below');
  test.setTimeout(120_000);
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/studio');
  await omar.getByRole('link', { name: /External parties/ }).click();
  await expect(omar.getByRole('heading', { level: 1, name: 'External parties' })).toBeVisible();
  await expect(omar.getByRole('list', { name: 'External parties' })).toContainText('Ministry of Finance');
  // Add one, find it by its short code, switch it off.
  await omar.getByRole('button', { name: 'Add a party' }).click();
  const dialog = omar.getByRole('dialog');
  await dialog.getByLabel('Name (English)').fill(`Ports Authority ${stamp}`);
  await dialog.getByLabel('Name (Arabic)').fill('هيئة الموانئ');
  await dialog.getByRole('textbox', { name: /Short code/ }).fill(`pa${stamp.slice(-4)}`);
  await dialog.getByRole('button', { name: 'Add a party' }).click();
  await expect(omar.getByText(`Ports Authority ${stamp} added`)).toBeVisible();
  await omar.getByRole('textbox', { name: 'Find by name, short code or email' }).fill(`PA${stamp.slice(-4).toUpperCase()}`);
  await expect(omar.getByRole('list', { name: 'External parties' }).getByRole('listitem')).toHaveCount(1);
  await shot(omar, 'x01-parties');
  await expectAccessible(omar, 'parties');
  await omar.getByRole('button', { name: `Edit Ports Authority ${stamp}` }).click();
  await omar.getByRole('dialog').getByRole('switch', { name: /In use/ }).click({ force: true });
  await omar.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(omar.getByRole('list', { name: 'External parties' })).toHaveCount(0);

  // Incoming: from the New menu; it goes to Sara at once.
  await openPortal(omar);
  await omar.getByRole('button', { name: 'More ways to start' }).click();
  await omar.getByRole('menuitem', { name: /Register incoming letter/ }).click();
  await expect(omar.getByRole('heading', { level: 1, name: 'Register an incoming letter' })).toBeVisible();
  await omar.getByRole('combobox', { name: /External party/ }).click();
  await omar.getByRole('option', { name: 'Ministry of Finance' }).click();
  await omar.getByRole('textbox', { name: 'Their reference' }).fill(`MOF/OUT/${stamp}`);
  const subject = `Budget ceiling 2027 ${stamp}`;
  await omar.getByRole('textbox', { name: 'Subject' }).fill(subject);
  const to = omar.getByRole('combobox', { name: /^Recipient/ });
  await to.fill('Sara');
  await omar.getByRole('option', { name: /Sara/ }).first().click();
  await omar.keyboard.press('Escape');
  await omar.locator('input[type=file]').setInputFiles(path.join(here, 'support/memo.docx'));
  await shot(omar, 'x02-incoming-form');
  await expectAccessible(omar, 'incoming form');
  await omar.getByRole('button', { name: 'Register and send' }).click();
  await omar.waitForURL(/\/memos\/[0-9a-f-]{36}/);
  await expect(omar.getByText('Received from Ministry of Finance')).toBeVisible();
  await expect(omar.getByText(`Their reference MOF/OUT/${stamp}`)).toBeVisible();

  const sara = await signIn(browser, 'sara', 'en');
  await waitInInbox(sara, subject);
  const row = sara.getByRole('row').filter({ hasText: subject });
  await expect(row.getByText(/^IN\/\d{4}\/\d{4}$/)).toBeVisible();
  await expect(row.getByText('For action')).toBeVisible();
  // The party's own reference finds it too.
  await go(sara, `/search?q=${encodeURIComponent(`MOF/OUT/${stamp}`)}`);
  await expect(sara.getByRole('main').getByRole('link', { name: /^IN\/\d{4}\/\d{4}$/ }).first()).toBeVisible();
});

test('Outgoing memo to an external party, approved and dispatched', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the memo page is checked on the desktop');
  test.setTimeout(150_000);
  const subject = `Request for the 2027 budget review ${stamp}`;
  const layla = await signIn(browser, 'layla', 'en');
  await go(layla, '/services/internal-memo');
  await layla.waitForURL(/\/memos\//);
  await layla.getByText('External (outgoing)').click();
  const to = layla.getByRole('combobox', { name: /^Recipient/ });
  await to.click();
  await to.fill('Finance');
  await layla.getByRole('option', { name: 'Ministry of Finance' }).click();
  await layla.keyboard.press('Escape');
  await layla.getByRole('textbox', { name: 'Subject' }).fill(subject);
  await layla.locator('input[type=file][accept*=".docx"]').setInputFiles(path.join(here, 'support/memo.docx'));
  await expect(layla.getByText('New version saved')).toBeVisible();
  await shot(layla, 'x03-outgoing-draft');
  await expectAccessible(layla, 'outgoing memo');
  const memoPath = new URL(layla.url()).pathname;
  await layla.getByRole('combobox', { name: 'Workflow' }).click();
  await layla.getByRole('option', { name: /^Memo approval/ }).click();
  await layla.getByRole('button', { name: 'Start workflow' }).click();
  await layla.waitForURL(/\/tasks\/inbox/, { timeout: 15_000 });

  for (const who of ['omar', 'faisal'] as const) {
    const p = await signIn(browser, who, 'en');
    await waitInInbox(p, subject);
    await p.getByText(subject).first().dblclick();
    await p.waitForURL(/\/memos\//);
    await p.getByRole('button', { name: /^Approve$/ }).click();
    await expect(p.getByRole('button', { name: /^Approve$/ })).toHaveCount(0);
  }

  // Sent with an OUT reference; Layla records that it went by email; the memo closes.
  await go(layla, memoPath);
  const dispatch = layla.getByRole('region', { name: 'Delivery to external parties' });
  await expect(dispatch).toContainText('1 party still waiting for its copy');
  await expect(layla.getByText(/OUT\/\d{4}\/\d{4}/).first()).toBeVisible();
  await dispatch.getByRole('button', { name: 'Record dispatch to Ministry of Finance' }).click();
  await layla.getByRole('dialog').getByLabel('Note').fill('Sent to the minister office');
  await layla.getByRole('dialog').getByRole('button', { name: 'Record dispatch' }).click();
  await expect(dispatch).toContainText('Every party has its copy');
  await expect(dispatch).toContainText('Sent to the minister office');
  await shot(layla, 'x04-dispatched');
  await expectAccessible(layla, 'dispatched');
});

test('External parties and incoming letter in Arabic on a phone', async ({ browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone only');
  const omar = await signIn(browser, 'omar', 'ar', { viewport: { width: 412, height: 915 }, isMobile: true });
  await go(omar, '/studio/parties');
  await expect(omar.getByRole('heading', { level: 1, name: 'الجهات الخارجية' })).toBeVisible();
  await expect(omar.getByText('وزارة المالية').first()).toBeVisible();
  await shot(omar, 'x10-parties-ar-phone');
  await expectAccessible(omar, 'parties ar');
  await go(omar, '/memos/incoming');
  await expect(omar.getByRole('heading', { level: 1, name: 'تسجيل خطاب وارد' })).toBeVisible();
  await shot(omar, 'x11-incoming-ar-phone');
  await expectAccessible(omar, 'incoming ar');
});
