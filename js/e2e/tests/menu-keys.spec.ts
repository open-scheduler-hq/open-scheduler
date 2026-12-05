/**
 * The booking menu from the keyboard (review of the hold-menu fix, docs/bryntum.md): for Space or Shift+F10 on a
 * focused booking, Bryntum dispatches a `contextmenu` of its own, as for a held finger, so it met the same bug: in a
 * shadow root, the menu closed as it opened. It stays open, at the booking.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { bar, booking, open, openPage, sheet, THIS_WEEK, workspaceId } from './helpers';

/** Focuses `target` (the nearest element Bryntum made focusable), presses `key`, and checks the menu stays. */
async function keyForMenu(page: Page, tag: string, target: Locator, key: string, focus = 'script'): Promise<void> {
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('no box');
  if (focus === 'click') {
    await target.click(); // a list cell takes the focus from a click, which opens nothing on a desktop
  } else {
    await target.evaluate((element) => {
      let found: HTMLElement | null = element as HTMLElement;
      while (found && found.tabIndex < 0) found = found.parentElement;
      found?.focus();
    });
  }
  await page.keyboard.press(key);
  const menu = page.locator(`${tag} .b-menu`);
  await expect(menu).toBeVisible();
  await page.waitForTimeout(500); // a menu that closes on its own has gone by then (it fades out in about 150 ms)
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeVisible();
  const shown = await menu.boundingBox();
  if (!shown) throw new Error('no menu box');
  const near = 16; // aligned to a point in the booking, or flipped to fit: it touches the booking either way
  expect(shown.x).toBeLessThan(box.x + box.width + near);
  expect(shown.x + shown.width).toBeGreaterThan(box.x - near);
  expect(shown.y).toBeLessThan(box.y + box.height + near);
  expect(shown.y + shown.height).toBeGreaterThan(box.y - near);
  await expect(sheet(page, tag)).toHaveCount(0);
}

for (const key of ['Space', 'Shift+F10']) {
  test(`${key} on a focused bar opens the booking menu, which stays open`, async ({ page }) => {
    await open(page, THIS_WEEK);
    const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
    const shown = await bar(page, imaging, 'Microscope 1');
    await keyForMenu(page, 'os-timeline', shown.locator('.b-sch-event'), key);
  });
}

test('Space on a focused calendar entry opens the booking menu, which stays open', async ({ page }) => {
  await openPage(page, '/demo/calendar', 'locale=en&view=day&date=2026-12-15', 'Alice', 'os-calendar');
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const entry = page.locator(`os-calendar .b-cal-event-wrap[data-event-id="${imaging.id}"]`).first();
  await keyForMenu(page, 'os-calendar', entry, 'Space');
});

test('Space on a focused list row opens the booking menu, which stays open', async ({ page }) => {
  await openPage(page, '/demo/list', 'locale=en', 'Alice', 'os-list');
  const lab = await workspaceId(page, 'Lab equipment');
  await page.goto(`/demo/list?workspace=${lab}&locale=en&from=2026-12-14&to=2026-12-27`);
  const imaging = await booking(page, 'Lab equipment', 'Cell imaging');
  const cell = page.locator(`os-list .b-grid-row[data-id="${imaging.id}"] .b-grid-cell`).first();
  await keyForMenu(page, 'os-list', cell, 'Space', 'click');
});
