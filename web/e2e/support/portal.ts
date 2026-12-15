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
  await page.getByRole('button', { name: /^(Profile|حسابي)$/ }).click();
  const panel = page.getByRole('dialog', { name: /^(Profile|حسابي)$/ });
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

/** The self portal (what waits for you, your requests): the logo (top bar or rail) or Self portal on the rail. */
export async function openPortal(page: Page): Promise<void> {
  await page.locator('a[href="/tasks/inbox"]').filter({ visible: true }).first().click();
  await page.waitForURL(/\/tasks\/inbox/);
  await page.waitForLoadState('networkidle');
}

/**
 * After Submit the requester is back on Self portal; the toast names the new request. Opens it
 * (from My requests) and returns its number and page path.
 */
export async function openSubmitted(page: Page): Promise<{ number: string; path: string }> {
  await page.waitForURL(/\/tasks\/inbox/);
  const toast = page
    .locator('.mantine-Notifications-root')
    .getByText(/[A-Z]+\d{4,}/)
    .first();
  await expect(toast).toBeVisible();
  const number = /([A-Z]+\d{4,})/.exec((await toast.textContent()) ?? '')![1]!;
  console.log('request number', number);
  // It is listed under My open requests; the test goes to its full page.
  await go(page, '/tasks/open');
  const path = (await page.locator('main a[href^="/requests/"]').filter({ hasText: number }).first().getAttribute('href'))!;
  await go(page, path);
  return { number, path };
}

/** Every service: All services atop the services rail (wide screens), else "Request a service" in the top bar's New menu. */
export async function openServices(page: Page): Promise<void> {
  const all = page.getByRole('link', { name: /^(All services|كل الخدمات)$/ }).filter({ visible: true });
  if (await all.count()) await all.first().click();
  else {
    await page
      .getByRole('button', { name: /^(More ways to start|طرق أخرى للبدء|New|جديد)$/ })
      .filter({ visible: true })
      .first()
      .click();
    await page.getByRole('menuitem', { name: /^(Request a service|اطلب خدمة)/ }).click();
  }
  await page.waitForURL(/\/services$/);
}

/** A place in the app: on the rail (desktop) or bottom bar (phone), else in the profile panel. */
export async function openMenuItem(page: Page, name: string | RegExp): Promise<void> {
  const inNav = page.getByRole('navigation', { name: /Main menu|القائمة الرئيسية/ }).getByRole('link', { name });
  if (await inNav.count()) await inNav.first().click();
  else {
    await page.getByRole('button', { name: /^(Profile|حسابي)$/ }).click();
    await page
      .getByRole('dialog', { name: /^(Profile|حسابي)$/ })
      .getByRole('link', { name })
      .click();
  }
  await page.waitForLoadState('networkidle');
}
