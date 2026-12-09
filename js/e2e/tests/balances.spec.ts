/**
 * `<os-balances>` on the demo's balances page (M8 plan decisions 27, 33). The sample's "Annual leave" in Vacation:
 * Alice carried 3 days over from 2025, to take by 31 March 2026; Bob joined on 1 July 2026, so his 2026 allowance is
 * 13 of 25 days. The page pins the date to 1 February 2026, so nothing here depends on today; Ascension Day
 * (Thursday, 14 May 2026) makes Friday a bridge day in Bavaria.
 */
import { expect, type Page, test } from '@playwright/test';
import { closeWindows, openPage } from './helpers';

const PAGE = '/demo/balances';
const DAY = 'date=2026-02-01';

test.afterEach(closeWindows);

function card(page: Page, quota = 'Annual leave') {
  return page.locator('os-balances .osb-row').filter({ hasText: quota });
}

async function open(page: Page, query: string, user = 'Alice'): Promise<void> {
  await openPage(page, PAGE, `${DAY}&${query}`, user, 'os-balances');
  await expect(card(page)).toBeVisible();
}

test('Alice sees what she carried over, and when it expires, and a bridge day', async ({ page }) => {
  await open(page, 'locale=en');
  await expect(card(page).locator('h3')).toHaveText('Annual leave');
  await expect(card(page)).toContainText('Allowance: 25 days');
  await expect(card(page)).toContainText('Added: 3 days');
  await expect(card(page).locator('.osb-expiring')).toHaveText('3 days expire on Mar 31, 2026');
  await expect(card(page).locator('.osb-period')).toHaveText('Jan 1, 2026 – Dec 31, 2026');
  const bridges = page.locator('os-balances .osb-bridge');
  await expect(bridges.filter({ hasText: 'Take May 15, 2026' })).toHaveText(
    /^1 day off for 4 days away · Take May 15, 2026 · May 14, 2026 – May 17, 2026: /,
  );
});

test('Bob, who joined in July, sees his pro-rated allowance beside the full one', async ({ page }) => {
  await open(page, 'locale=en');
  await page.locator('#person').selectOption({ label: 'Bob' });
  await expect(card(page)).toContainText('Allowance: 13 days of 25 days');
  await expect(card(page).locator('.osb-expiring')).toHaveCount(0);
});

test('in German', async ({ page }) => {
  await open(page, 'locale=de');
  await expect(page.locator('os-balances h2')).toHaveText('Kontingente');
  await expect(card(page)).toContainText('Anspruch: 25 Tage');
  await expect(card(page).locator('.osb-expiring')).toHaveText('3 Tage verfallen am 31.03.2026');
  await expect(page.locator('os-balances .osb-bridge').filter({ hasText: '15.05.2026' })).toContainText(
    '1 Tag frei für 4 Tage am Stück',
  );
});

test('on a phone, the cards stack in one column', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'locale=en');
  await expect(page.locator('os-balances .osb')).toHaveClass(/osb-narrow/);
  const box = await card(page).boundingBox();
  expect(box?.width ?? 0).toBeLessThanOrEqual(390);
});
