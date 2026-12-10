import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, go, openMenuItem, signIn } from './support/portal';

/** Admin dashboard, the Case Workflow report and a person's activity, in English and Arabic. */
const shots = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

for (const lang of ['en', 'ar'] as const) {
  const L = lang === 'en';
  test(`Dashboard, report and activity (${lang})`, async ({ browser }, info) => {
    const omar = await signIn(browser, 'omar', lang);
    await openMenuItem(omar, L ? /Studio/ : /الاستوديو/);
    await omar.getByRole('link', { name: L ? /^Dashboard/ : /^لوحة المتابعة/ }).click();
    await expect(omar.getByRole('heading', { level: 1, name: L ? 'Dashboard' : 'لوحة المتابعة' })).toBeVisible();
    const figures = omar.getByRole('list', { name: L ? 'Headline figures' : 'الأرقام الرئيسية' });
    await expect(figures.getByRole('listitem')).toHaveCount(5);
    await expect(omar.getByRole('region', { name: L ? 'Directory sync' : 'مزامنة الدليل' })).toBeVisible();
    await expect(omar.getByRole('region', { name: L ? 'Message delivery (7 days)' : 'تسليم الرسائل (7 أيام)' })).toBeVisible();
    await shot(omar, `i01-dashboard-${lang}-${info.project.name}`);
    await expectAccessible(omar, `dashboard ${lang}`);

    await omar
      .getByRole('region', { name: L ? 'Reports' : 'التقارير' })
      .getByRole('link')
      .first()
      .click();
    // The overview above has its own table (who requests wait on); the report table comes last.
    const table = omar.getByRole('table').last();
    const empty = omar.getByText(L ? 'No requests were submitted in this period.' : 'لم تُقدَّم طلبات خلال هذه الفترة.');
    await expect(table.or(empty)).toBeVisible();
    await omar.locator('.mantine-SegmentedControl-label', { hasText: L ? '12 months' : '12 شهراً' }).click();
    await expect(omar).toHaveURL(/days=365/);
    await expect(table.or(empty)).toBeVisible();
    await shot(omar, `i02-report-${lang}-${info.project.name}`);
    await expectAccessible(omar, `report ${lang}`);

    await go(omar, '/studio/people');
    await omar.getByRole('link', { name: /Layla Al Mansoori/ }).click();
    const activity = omar.getByRole('region', { name: L ? 'Activity' : 'النشاط' });
    await expect(activity).toBeVisible();
    await activity.scrollIntoViewIfNeeded();
    await shot(omar, `i03-activity-${lang}-${info.project.name}`);
  });
}
