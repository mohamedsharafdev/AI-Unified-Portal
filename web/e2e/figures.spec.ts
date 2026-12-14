import { expect, test } from '@playwright/test';
import { expectAccessible, go, signIn } from './support/portal';

test.use({ actionTimeout: 15_000 });

/** The figures above the self portal are interactive: a part of a figure filters the list below, a tile opens its list. */
test('Figures filter the inbox and open their lists', async ({ browser }, info) => {
  test.skip(info.project.name === 'phone', 'the same buttons on a phone; the desktop run covers them');
  const omar = await signIn(browser, 'omar', 'en');
  await go(omar, '/tasks/inbox');
  const figures = omar.getByRole('region', { name: 'Summary' });
  await expect(figures).toBeVisible();

  // "N on time" under Waiting for you: the list shows only those, with a removable filter.
  await omar
    .getByRole('button', { name: /on time$/ })
    .first()
    .click();
  const filters = omar.getByRole('group', { name: 'Filters on the list' });
  await expect(filters.getByRole('button', { name: 'Remove filter: On time' })).toBeVisible();
  await expect(filters.getByText(/shown$/)).toBeVisible();
  await expect(omar).toHaveURL(/due=onTime/);
  await expectAccessible(omar, 'figures filter');
  await filters.getByRole('button', { name: 'Remove filter: On time' }).click();
  await expect(filters).toHaveCount(0);

  // The Overdue tile filters (and a second press clears); the decisions tiles open My actions.
  // (The list scrolls into view on a filter; back to the top, where the sticky greeting cannot cover the tiles.)
  const top = () => omar.evaluate(() => window.scrollTo(0, 0));
  await top();
  await omar.getByRole('button', { name: 'Show only the overdue ones' }).click({ position: { x: 24, y: 20 } });
  await expect(omar).toHaveURL(/due=overdue/);
  await top();
  await omar.getByRole('button', { name: 'Show only the overdue ones' }).click({ position: { x: 24, y: 20 } });
  await expect(omar).not.toHaveURL(/due=/);
  await top();
  await omar
    .getByRole('link', { name: 'Open your decisions' })
    .first()
    .click({ position: { x: 24, y: 20 } });
  await expect(omar).toHaveURL(/\/tasks\/actions/);
});
