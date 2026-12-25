/**
 * How three of Equipment & rooms' pages look where a unit test can't measure them, in Chromium: the QR codes' sheet,
 * printed while the page is dark, is black on white as ever, with nothing of the app around it; "Take out of service",
 * with a planned start, an end and a number asked for, shows all of itself on a small laptop's screen; and a closed day
 * in Settings has its fields inside its frame, on a laptop and on the narrowest phone.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');

test.use({ locale: 'en-US', viewport: { width: 1400, height: 800 } });

/** Equipment in an organization of Alice's, with a loan item of which there are five. */
async function shop(alice: Api, name: string): Promise<{ organization: string; item: string }> {
  const organization = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const { categories } = await alice.library<{ categories: { resource_type_id: string; preset: string }[] }>(
    'GET',
    '/plugins/products/equipment',
    undefined,
    organization,
  );
  const item = await alice.library<{ id: string }>(
    'POST',
    '/plugins/products/equipment/items',
    { category_id: categories.find(({ preset }) => preset === 'loan')?.resource_type_id, name: 'Laptops', capacity: 5 },
    organization,
  );
  return { organization, item: item.id };
}

/** An element's color, as the red, green and blue it paints on white. */
const painted = (part: Locator, property: 'color' | 'backgroundColor' | 'fill') =>
  part.evaluate((element, name) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no canvas');
    for (const color of ['#fff', getComputedStyle(element)[name]]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, property);

/** What of a dialog has to be scrolled to be seen: each part that is higher than its room, with both heights. */
const cutParts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="dialog"], [role="dialog"] *')]
      .filter((part) => /auto|scroll/.test(getComputedStyle(part).overflowY) && part.scrollHeight > part.clientHeight)
      .map((part) => [part.tagName, part.className, part.scrollHeight, part.clientHeight]),
  );

test('a sheet of QR codes printed from the dark page is black on white', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, PEOPLE.alice, t);
  const { organization } = await shop(await asPerson(page), `Print ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/equipment/catalogue?qr=all`);
  const code = page.locator('.qr-sheet figure').first();
  await expect(code).toBeVisible();
  // It is the dark page that is printed.
  expect(await painted(page.locator('body'), 'backgroundColor')).not.toEqual([255, 255, 255]);

  await page.emulateMedia({ colorScheme: 'dark', media: 'print' });
  await expect(page.getByRole('banner')).toBeHidden();
  await expect(page.getByRole('heading')).toHaveCount(0);
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect.poll(() => painted(page.locator('body'), 'backgroundColor')).toEqual([255, 255, 255]);
  expect(await painted(page.locator('.qr-sheet'), 'backgroundColor')).toEqual([255, 255, 255]);
  expect(await painted(code.locator('.qr-name'), 'color')).toEqual([0, 0, 0]);
  expect(await painted(code.locator('.qr-link'), 'color')).toEqual([0, 0, 0]);
  expect(await painted(code.locator('svg path').last(), 'fill')).toEqual([0, 0, 0]);
});

test('“Take out of service” with everything it asks needs no scrolling at 1400 × 800', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization, item } = await shop(await asPerson(page), `Out ${tagOf('en', info)}`);
  await page.goto(`/o/${organization}/r/${item}`);
  await page.getByRole('button', { name: t('app.equipment.item.takeOut'), exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: t('app.equipment.item.fromPlanned'), exact: true }).check();
  await dialog.getByRole('radio', { name: t('app.equipment.item.untilEnd'), exact: true }).check();
  await expect(dialog.getByLabel(t('app.equipment.item.amount'), { exact: true })).toBeVisible();
  await expect(dialog.getByLabel(t('app.equipment.item.note'), { exact: true })).toBeVisible();
  expect(await cutParts(page)).toEqual([]);
  await expect(dialog.getByRole('heading').first()).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: t('app.equipment.item.takeOut'), exact: true })).toBeInViewport({
    ratio: 1,
  });
});

test('a closed day’s fields stand inside its frame, on a laptop and on the narrowest phone', async ({ page }, info) => {
  await signIn(page, PEOPLE.alice, t);
  const { organization } = await shop(await asPerson(page), `Closed ${tagOf('en', info)}`);
  const day = page.getByRole('group', { name: t('app.equipment.settings.closedDay', { n: 1 }), exact: true });
  for (const viewport of [
    { width: 1400, height: 800 },
    { width: 320, height: 700 },
  ]) {
    // Opened at each size: a page made narrower takes a moment to change its header for a phone's.
    await page.setViewportSize(viewport);
    await page.goto(`/o/${organization}/equipment/settings`);
    await page.getByRole('button', { name: t('app.equipment.settings.addClosedDay'), exact: true }).click();
    await expect(day).toBeVisible();
    const measured = await day.evaluate((frame) => {
      const { left, right } = frame.getBoundingClientRect();
      const parts = [...frame.querySelectorAll('.field, button')].map((part) => part.getBoundingClientRect());
      return {
        parts: parts.length,
        outside: parts.filter((part) => part.left < left || part.right > right).length,
        narrow: Math.min(...[...frame.querySelectorAll('.field')].map((field) => field.clientWidth)),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(measured).toMatchObject({ outside: 0, sideways: 0 });
    expect(measured.parts).toBeGreaterThanOrEqual(4);
    expect(measured.narrow).toBeGreaterThan(120);
  }
});
