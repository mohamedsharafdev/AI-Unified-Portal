import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn } from './support/portal';

/**
 * Automatic delegation during leave (Phase 5): the Annual leave service hands the
 * requester's approvals to a stand-in once approved. The Studio shows the setting
 * in both languages; Layla books leave with Yousef as her stand-in; once Omar
 * approves, her Delegation page shows the handover for exactly those days.
 */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test('Studio: the leave setting reads well in English and Arabic', async ({ browser }, info) => {
  for (const lang of ['en', 'ar'] as const) {
    const huda = await signIn(browser, 'huda', lang);
    await go(huda, '/studio/apps/cw/services/annual-leave');
    // A draft already open (from an earlier run) is continued instead of starting a second one.
    await huda.getByRole('button', { name: lang === 'en' ? /^(Edit|Continue editing)/ : /^(تعديل|متابعة التعديل)/ }).click();
    // The guided page: open its "After approval" step.
    await huda
      .getByRole('navigation', { name: lang === 'en' ? 'Steps to design this service' : 'خطوات تصميم هذه الخدمة' })
      .getByRole('button', { name: lang === 'en' ? /After approval/ : /بعد الموافقة/ })
      .click();
    const section = huda.getByRole('region', { name: lang === 'en' ? 'After approval' : 'بعد الموافقة' });
    await expect(section).toBeVisible();
    await expect(section.getByRole('switch', { name: lang === 'en' ? /hand over approvals/ : /تفويض الموافقات/ })).toBeChecked();
    await expect(section.getByRole('combobox', { name: lang === 'en' ? /^First day of leave/ : /^أول يوم في الإجازة/ })).toHaveValue(
      lang === 'en' ? 'First day of leave' : 'أول يوم في الإجازة',
    );
    await section.scrollIntoViewIfNeeded();
    await shot(huda, `l01-studio-leave-${lang}-${info.project.name}`);
    await expectAccessible(huda, `leave setting ${lang}`);
    await huda.context().close();
  }
});

test('Approved leave hands the requester approvals to the stand-in for those days', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'one run is enough for the flow');
  const layla = await signIn(browser, 'layla', 'en');
  await openMenuItem(layla, /^Services$/);
  await layla
    .getByRole('link', { name: /Annual leave/ })
    .first()
    .click();
  await layla.getByLabel(/^First day of leave/).fill(day(30));
  await layla.getByLabel(/^Last day of leave/).fill(day(32));
  await layla.getByRole('combobox', { name: /^Who approves for you/ }).fill('Yousef');
  await layla.getByRole('option', { name: /Yousef Rahman/ }).click();
  await shot(layla, 'l02-leave-request');
  await layla.getByRole('button', { name: /^Submit/ }).click();
  await layla.waitForURL(/\/requests\//);
  const number = (await layla
    .locator('main')
    .getByText(/^REQ\d+$/)
    .first()
    .textContent())!;

  const omar = await signIn(browser, 'omar', 'en');
  await openMenuItem(omar, /Inbox/);
  await omar.getByRole('link', { name: number }).click();
  await omar.locator('.mantine-SegmentedControl-label', { hasText: /^Approve$/ }).click();
  await omar
    .getByRole('button', { name: /^Approve$/ })
    .last()
    .click();
  await expect(omar.getByText(/Approved/).first()).toBeVisible();

  // The worker creates the delegation once the approval completes: reopen the page until it shows.
  await openMenuItem(layla, /Delegation/);
  const given = layla.getByRole('region', { name: 'Delegations you gave' });
  await expect
    .poll(
      async () => {
        await go(layla, '/');
        await go(layla, '/delegation');
        return (await given.textContent()) ?? '';
      },
      { timeout: 30_000, intervals: [1000] },
    )
    .toContain('Yousef Rahman');
  await shot(layla, 'l03-delegation-created');

  const ar = await signIn(browser, 'layla', 'ar');
  await openMenuItem(ar, /التفويض/);
  await expect(ar.getByText('Yousef Rahman').first()).toBeVisible();
  await shot(ar, 'l04-delegation-created-ar');
});
