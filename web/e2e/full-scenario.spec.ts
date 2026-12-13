import { expect, type APIRequestContext, type Page, request, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn, openServices, openPortal } from './support/portal';

/**
 * The owner's end-to-end Case Workflow test (Phase 5), the same steps as
 * docs/testing/end-to-end-test.md:
 *
 *  1. Omar (Studio admin) adds Noura from the directory: department Sales and
 *     manager Omar come from the directory; Faisal heads Sales.
 *  2. Omar makes a group for the people allowed to order business cards and puts Noura in it.
 *  3. Huda designs the service (form + flow: line manager, then department head)
 *     and limits it to that group; Sara publishes it.
 *  4. Noura finds it under Services and submits it: "request received" arrives by email.
 *  5. Omar gets "approval needed" (email and Teams) and approves; Faisal rejects
 *     with a comment: "request rejected" arrives in Noura's inbox.
 *
 * Needs a fresh stack (Noura is added once) and Mailpit on MAILPIT_URL (default http://localhost:8025).
 */
const shots = process.env.SHOTS_DIR;
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const TEAMS = process.env.TEAMS_URL ?? 'https://localhost:8443/teams/messages';
const stamp = Date.now().toString(36);
const SERVICE = `Business cards ${stamp}`;
const SERVICE_AR = `بطاقات العمل ${stamp}`;
const GROUP = `Business card requesters ${stamp}`;

async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

async function pickOption(page: Page, label: string | RegExp, option: string | RegExp) {
  await page.getByLabel(label).first().click();
  await page.getByRole('option', { name: option }).first().click();
}

async function decide(page: Page, decision: RegExp, comment?: string) {
  if (comment) await page.getByLabel(/^Comment|^التعليق/).fill(comment);
  await page.getByRole('button', { name: decision }).last().click();
}

/** Subjects of the emails Mailpit received for an address, newest first. */
async function inbox(api: APIRequestContext, address: string): Promise<string[]> {
  const r = await api.get(`${MAILPIT}/api/v1/search`, { params: { query: `to:${address}` } });
  if (!r.ok()) return [];
  const body = (await r.json()) as { messages: { Subject: string }[] };
  return body.messages.map((m) => m.Subject);
}

async function expectMail(api: APIRequestContext, address: string, subject: RegExp) {
  await expect
    .poll(async () => (await inbox(api, address)).some((s) => subject.test(s)), { timeout: 30_000, message: `email "${subject}" to ${address}` })
    .toBe(true);
}

test('End to end: add an employee, design the service and flow, request, approve, reject, notifications', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough; the screens are checked on phones elsewhere');
  test.setTimeout(240_000);
  const api = await request.newContext({ ignoreHTTPSErrors: true });

  // 1. Add Noura from the directory.
  const omar = await signIn(browser, 'omar', 'en');
  await openMenuItem(omar, /Studio/);
  await omar
    .getByRole('link', { name: /People/ })
    .first()
    .click();
  await omar.getByRole('button', { name: 'Add from directory' }).click();
  await omar.getByLabel('Search the directory').fill('Noura');
  const add = omar.getByRole('button', { name: 'Add Noura Al Shehri' });
  if (
    await add.waitFor({ timeout: 8_000 }).then(
      () => true,
      () => false,
    )
  ) {
    await add.click();
  } else {
    // Already added on an earlier run of this stack: open her page instead.
    await omar.keyboard.press('Escape');
    await omar.getByRole('link', { name: /Noura Al Shehri/ }).click();
  }
  await expect(omar.getByRole('heading', { level: 1, name: /Noura Al Shehri/ })).toBeVisible();
  await expect(omar.getByRole('combobox', { name: /^Department/ })).toHaveValue('Sales');
  await expect(omar.getByRole('combobox', { name: /^Manager/ })).toHaveValue(/Omar Haddad/);
  await expect(omar.getByText('"Department head" steps go to Faisal Al Harbi.')).toBeVisible();
  await shot(omar, 'e01-noura-added');

  // 2. A group for who may order business cards, with Noura in it.
  await go(omar, '/studio/groups');
  await omar.getByRole('button', { name: 'New group' }).click();
  await omar.getByRole('dialog').getByLabel('Name').fill(GROUP);
  await omar.getByRole('button', { name: 'Create group' }).click();
  await expect(omar.getByRole('heading', { level: 1, name: GROUP })).toBeVisible();
  await omar.getByRole('combobox', { name: 'Add a person' }).fill('Noura');
  await omar.getByRole('option', { name: /Noura Al Shehri/ }).click();
  await omar.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(omar.getByRole('list', { name: /1 member/ })).toContainText('Noura Al Shehri');
  await shot(omar, 'e02-group');

  // 3. Huda designs the service: form, flow (line manager, then department head), audience = the group.
  const huda = await signIn(browser, 'huda', 'en');
  await openMenuItem(huda, /Studio/);
  await huda.getByRole('link', { name: /Case Workflow/ }).click();
  await huda.getByRole('button', { name: 'New service' }).click();
  const dialog = huda.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: false }).first().fill(SERVICE);
  await dialog.getByLabel('Category').fill('Administration');
  await dialog.getByRole('button', { name: 'Start designing' }).click();
  // The guided page: each "Next" saves the step being left.
  await expect(huda.getByRole('heading', { level: 1, name: SERVICE })).toBeVisible();
  await huda.getByLabel('Service name (Arabic)').fill(SERVICE_AR);
  await huda.getByLabel('Description (English)').fill('Order printed business cards.');
  await huda.getByLabel('Description (Arabic)').fill('اطلب طباعة بطاقات العمل.');
  await huda.getByLabel('Category (Arabic)').fill('الشؤون الإدارية');
  await huda.getByRole('button', { name: 'Next: Who can request' }).click();
  await huda.getByRole('combobox', { name: 'Who', exact: true }).click();
  await huda.getByRole('option', { name: 'A group', exact: true }).click();
  await huda.getByRole('combobox', { name: /^Group/ }).click();
  await huda.getByRole('option', { name: GROUP }).click();
  await shot(huda, 'e03-service-audience');
  await huda.getByRole('button', { name: 'Next: Form' }).click();

  // Form: number of boxes.
  // The palette beside the canvas; a new field opens with its settings.
  await huda.getByRole('region', { name: 'Add field' }).getByRole('button', { name: 'Number', exact: true }).click();
  await huda.getByLabel('Label (English)').fill('Number of boxes');
  await huda.getByLabel('Label (Arabic)').fill('عدد العلب');
  await huda.getByLabel('Key').fill('boxes');
  await huda.getByLabel('Key').blur();
  await huda.getByRole('switch', { name: 'Required' }).check({ force: true });
  await huda.getByRole('button', { name: 'Next: Approval' }).click();

  // Flow: the line manager stage exists; add the department head.
  // The step offers ready approvals by name first; this service gets its own.
  await huda.getByRole('button', { name: 'This service needs a different approval: design one' }).click();
  await expect(huda.getByRole('region', { name: 'Approval flow diagram' })).toBeVisible();
  await huda.getByRole('button', { name: 'Add stage' }).click();
  await huda.getByLabel('Stage name (English)').fill('Department head');
  await huda.getByLabel('Stage name (Arabic)').fill('مدير الإدارة');
  await huda.getByLabel('Stage key').fill('department_head');
  await pickOption(huda, /^Approver/, /^Requester's department head$/);
  await shot(huda, 'e04-flow');
  await expectAccessible(huda, 'flow with department head');
  await huda.getByRole('button', { name: 'Next: After approval' }).click();
  await huda.getByRole('button', { name: 'Next: Word documents' }).click();
  await expect(huda.getByRole('button', { name: 'Add Word template' })).toBeVisible();
  await huda.getByRole('button', { name: 'Next: Review and send' }).click();
  // The designer picks who reviews it.
  await huda.getByPlaceholder('Choose who reviews it').click();
  await huda.getByRole('option', { name: /Sara Khalil/ }).click();
  await huda.getByRole('button', { name: 'Send for review', exact: true }).click();
  await expect(huda.getByText('No problems found. Ready for review.')).toBeVisible();
  await expect(huda.getByText('Waiting for review')).toBeVisible();
  const changeUrl = new URL(huda.url()).pathname;
  const sara = await signIn(browser, 'sara', 'en');
  await go(sara, changeUrl);
  await sara.getByRole('link', { name: 'Review and publish' }).click();
  await sara.getByRole('button', { name: 'Publish' }).click();
  await expect(sara.getByText('Published').first()).toBeVisible();

  // Only the group sees it: Khalid (not in the group) does not.
  const khalid = await signIn(browser, 'khalid', 'en');
  await openServices(khalid);
  await expect(khalid.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(khalid.getByRole('link', { name: new RegExp(SERVICE) })).toHaveCount(0);

  // 4. Noura requests it, in Arabic.
  const noura = await signIn(browser, 'noura', 'ar');
  await openServices(noura);
  await noura
    .getByRole('main')
    .getByRole('link', { name: new RegExp(`^${SERVICE_AR}`) })
    .click();
  await noura.getByLabel(/^التفاصيل/).fill('بطاقات باسمي ومسماي الجديد، فرع جدة.');
  await noura.getByLabel(/عدد العلب/).fill('2');
  await shot(noura, 'e05-noura-request-ar');
  await noura.getByRole('button', { name: /^إرسال/ }).click();
  await noura.waitForURL(/\/requests\//);
  const number = (await noura
    .locator('main')
    .getByText(/^REQ\d+$/)
    .first()
    .textContent())!;
  await expectMail(api, 'noura.alshehri@demo.example', new RegExp(`تم استلام طلبك ${number}|We received your request ${number}`));

  // 5. Omar: approval needed by email and in Teams; he approves.
  await expectMail(api, 'omar.haddad@demo.example', new RegExp(`Approval needed: ${number}`));
  await expect
    .poll(async () => ((await (await api.get(TEAMS)).json()) as { text: string }[]).some((m) => m.text.includes(number)), { timeout: 30_000 })
    .toBe(true);
  await openPortal(omar);
  await omar.getByRole('link', { name: number }).click();
  await decide(omar, /^Approve$/);
  await expect(omar.getByText(/Approved/).first()).toBeVisible();

  // Faisal, head of Sales, is next; he rejects with a comment.
  await expectMail(api, 'faisal.alharbi@demo.example', new RegExp(`Approval needed: ${number}`));
  const faisal = await signIn(browser, 'faisal', 'en');
  await openPortal(faisal);
  await faisal.getByRole('link', { name: number }).click();
  await expect(faisal.getByText('Department head').first()).toBeVisible();
  await shot(faisal, 'e06-department-head-decision');
  await decide(faisal, /^Reject$/, 'Cards are ordered centrally this quarter.');
  await expect(faisal.getByText(/Rejected/).first()).toBeVisible();

  // Noura is told.
  await expectMail(api, 'noura.alshehri@demo.example', new RegExp(`تم رفض طلبك ${number}|Your request ${number} was rejected`));
  const requestPath = new URL(noura.url()).pathname;
  await go(noura, '/tasks/inbox');
  await go(noura, requestPath);
  await expect(noura.getByText(/مرفوض|Rejected/).first()).toBeVisible();
  await shot(noura, 'e07-noura-rejected-ar');

  // The delivery log shows what was sent.
  await go(omar, '/studio/notifications?tab=log');
  await expect(omar.getByRole('table', { name: 'Sent messages' })).toContainText(number);
  await shot(omar, 'e08-delivery-log');
  await api.dispose();
});
