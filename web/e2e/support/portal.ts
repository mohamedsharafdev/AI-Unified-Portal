import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page } from '@playwright/test';

export const USERS = {
  layla: 'Layla Al Mansoori',
  omar: 'Omar Haddad',
  sara: 'Sara Khalil',
  yousef: 'Yousef Rahman',
  huda: 'Huda Saleh',
  khalid: 'Khalid Nasser',
  faisal: 'Faisal Al Harbi',
  mariam: 'Mariam Al Qahtani',
  noura: 'Noura Al Shehri',
} as const;

/** Signs in through the test IdP in a fresh browser context, in the given UI language. */
export async function signIn(
  browser: Browser,
  who: keyof typeof USERS,
  lang: 'en' | 'ar',
  opts: { viewport?: { width: number; height: number }; isMobile?: boolean } = {},
): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: lang === 'ar' ? 'ar-AE' : 'en-GB', ...opts });
  const page = await ctx.newPage();
  await page.goto('/?tenant=demo');
  await page.getByRole('button', { name: new RegExp(USERS[who]) }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/auth') && u.host === new URL(page.url()).host && !u.href.includes('8443'));
  await expect(page.locator('h1')).toBeVisible();
  // The saved language preference arrives with the profile a moment after the first screen.
  await page.waitForLoadState('networkidle');
  const current = await page.locator('html').getAttribute('lang');
  if (current !== lang) await switchLanguage(page, lang);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  return page;
}

/** The language switch lives in the account menu (desktop and phone). */
export async function switchLanguage(page: Page, lang: 'en' | 'ar'): Promise<void> {
  await page.getByRole('button', { name: /Account menu|قائمة الحساب/ }).click();
  const panel = page.getByRole('dialog', { name: /Account|الحساب/ });
  await panel.getByText(lang === 'ar' ? 'العربية' : 'English', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
}

/** In-app navigation (tokens live in memory, so a full page load would sign in again). */
export async function go(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    window.history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.waitForLoadState('networkidle');
}

/** Accessibility: no serious or critical axe violations on the current screen. */
export async function expectAccessible(page: Page, label: string): Promise<void> {
  // Screens fade and slide in: check the settled screen, not a half-transparent frame (reduced motion ends every animation at once).
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    bad.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join('; ')})`),
    label,
  ).toEqual([]);
}

/** Menu item in the navigation; on phones the menu opens first. */
/** The self portal (what waits for you, your requests) is the logo in the top bar. */
export async function openPortal(page: Page): Promise<void> {
  await page.getByRole('banner').locator('a[href="/tasks/inbox"]').first().click();
  await page.waitForURL(/\/tasks\/inbox/);
  await page.waitForLoadState('networkidle');
}

/** Every service is behind Service Portal in the top bar (a button on desktop, an icon on phones). */
export async function openServices(page: Page): Promise<void> {
  await page
    .getByRole('banner')
    .getByRole('link', { name: /^(Service Portal|بوابة الخدمات)$/ })
    .filter({ visible: true })
    .first()
    .click();
  await page.waitForURL(/\/services$/);
}

export async function openMenuItem(page: Page, name: string | RegExp): Promise<void> {
  const burger = page.getByRole('button', { name: /Open menu|افتح القائمة|فتح القائمة/ });
  if (await burger.isVisible()) {
    // Phone: everything is in the drawer. A click while the previous page is still being replaced can be undone by the page change: retry until open.
    await expect(async () => {
      if (await burger.isVisible()) await burger.click();
      await expect(page.getByRole('button', { name: /Close menu|أغلق القائمة|إغلاق القائمة/ })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await page.getByRole('navigation').getByRole('link', { name }).first().click();
  } else {
    const inNav = page.getByRole('navigation').getByRole('link', { name });
    // Admin tools (Studio, Reports, Settings) are icons in the top bar on desktop.
    const inBar = page.getByRole('banner').getByRole('link', { name });
    if (await inNav.count()) await inNav.first().click();
    else if (await inBar.count()) await inBar.first().click();
    else {
      // Desktop: lists (drafts, completed, archived, delegation) live in the account panel.
      await page.getByRole('button', { name: /Account menu|قائمة الحساب/ }).click();
      await page
        .getByRole('dialog', { name: /Account|الحساب/ })
        .getByRole('link', { name })
        .click();
    }
  }
  await page.waitForLoadState('networkidle');
}
