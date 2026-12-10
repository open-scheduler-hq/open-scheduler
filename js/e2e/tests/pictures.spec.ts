/**
 * Pictures in the demo (M8 part E, Task 4): the seed gives Microscope 1 a picture (its device type's `photo` field).
 * Hovering its row in the timeline shows its tooltip with the picture, fetched through the element's client as a
 * `blob:` URL; a group row has no tooltip. The booking form's resource list shows the picture as a thumbnail.
 */
import { expect, test } from '@playwright/test';
import { bar, booking, closeWindows, NEXT_WEEK, open, openForm, treeRows } from './helpers';

test.afterEach(closeWindows);

test('hovering Microscope 1 shows its picture from a blob: URL, and a group row shows no tooltip', async ({ page }) => {
  await open(page, NEXT_WEEK, 'Bob');
  const fetched = page.waitForResponse((response) => /\/v1\/files\/[^/]+$/.test(response.url()));
  await treeRows(page)
    .filter({ hasText: /^\s*Microscope 1\s*$/ })
    .locator('.b-tree-cell')
    .hover();
  const tip = page.locator('.os-resource-tooltip');
  await expect(tip.locator('.os-resource-tip-name')).toHaveText('Microscope 1');
  const picture = tip.locator('img.os-resource-tip-picture');
  await expect(picture).toHaveAttribute('src', /^blob:/);
  const answer = await fetched;
  expect([answer.status(), answer.headers()['content-type']]).toEqual([200, 'image/png']);
  expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(tip.locator('.os-resource-tip-fields')).toContainText('MS-1001');

  await page.mouse.move(0, 0);
  await expect(tip).toBeHidden();
  await treeRows(page)
    .filter({ hasText: /^\s*Lab A\s*$/ })
    .locator('.b-tree-cell')
    .hover();
  await page.waitForTimeout(900); // past the hover delay: a group row shows nothing
  await expect(tip).toBeHidden();
});

test('the booking form’s list shows Microscope 1’s thumbnail', async ({ page }) => {
  await open(page, NEXT_WEEK, 'Bob');
  const workshop = await booking(page, 'Lab equipment', 'Training workshop');
  const form = await openForm(page, await bar(page, workshop, 'Laptops'));
  const option = form.locator('.osf-option').filter({ hasText: /^\s*Microscope 1\s*$/ });
  const thumb = option.locator('img.os-picker-thumb');
  await option.scrollIntoViewIfNeeded();
  await expect(thumb).toHaveAttribute('src', /^blob:/);
  await expect(thumb).toBeVisible();
  // Microscope 2 has no picture: no thumbnail
  await expect(
    form
      .locator('.osf-option')
      .filter({ hasText: /^\s*Microscope 2\s*$/ })
      .locator('img'),
  ).toHaveCount(0);
});
