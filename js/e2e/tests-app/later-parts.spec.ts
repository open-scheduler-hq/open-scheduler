/**
 * What comes after the first page (js/app-web/src/products/ahead.ts, src/pages/details-over.tsx): the pages of the
 * products and the details of a booking are scripts of their own. They are asked for before somebody presses what needs
 * them. Pressed sooner, or on a slow line, a booking's dialog stands at once, once, and keeps the focus as its content
 * comes; without a connection, and in a tab older than the server, it says so and "Try again" brings it. Browsers differ
 * in what they keep of a script that failed, so each of them runs this.
 */
import type { Page, Route } from '@playwright/test';
import { asPerson, mondayIn, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
/** Any script of the app; what every product shares, with a booking's details; and Equipment's pages for everyone. */
const SCRIPT = /\/assets\/[^/]*\.js$/;
const SHARED = /\/assets\/shared-[^/]*\.js$/;
const EVERYONE = /\/assets\/everyone-[^/]*\.js$/;

/**
 * Alice, signed in, with a booking of the room Ada in an organization of its own; its list's address. A test that holds
 * a script back does so before this: signing in brings some, and Safari keeps a script over a page loaded anew.
 */
async function withBooking(page: Page, name: string): Promise<string> {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const { categories } = await library<{
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const rooms = categories.find(({ preset }) => preset === 'room');
  const room = await library<{ id: string }>('POST', '/plugins/products/equipment/items', {
    category_id: rooms?.resource_type_id,
    name: 'Ada',
    capacity: 1,
  });
  const opens = Date.parse(`${mondayIn(1)}T08:00:00Z`);
  await library('POST', '/bookings', {
    booking_type_id: rooms?.booking_type_id,
    start: new Date(opens).toISOString(),
    end: new Date(opens + 60 * 60_000).toISOString(),
    resources: [{ resource_id: room.id }],
    description: 'Point 1 of the agenda',
  });
  return `/o/${organization}/equipment/bookings`;
}

const entry = (page: Page) => page.getByRole('main').getByRole('link', { name: 'Ada', exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
const heading = (page: Page) => page.getByRole('heading', { level: 1, includeHidden: true });
const focusInDialog = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest('[role="dialog"], .dialog') !== null);

/**
 * Notes from now on, at each picture and at each change of the page, how many dialogs there are and how dark the page
 * behind them is; the function it gives reads the notes. The pictures show a fade. The changes show one dialog going
 * and another coming, which a slow machine has no picture of.
 */
async function watchDialogs(page: Page) {
  await page.evaluate(() => {
    const seen: [dialogs: number, behind: number][] = [];
    Object.assign(window, { __osSeen: seen });
    const note = () => {
      const behind = [...document.querySelectorAll('.dialog .MuiBackdrop-root')].map((one) =>
        Number(getComputedStyle(one).opacity),
      );
      seen.push([document.querySelectorAll('[role="dialog"]').length, Math.max(0, ...behind)]);
    };
    const eachPicture = () => {
      note();
      requestAnimationFrame(eachPicture);
    };
    eachPicture();
    const changes = { childList: true, subtree: true, attributeFilter: ['class', 'style'] };
    new MutationObserver(note).observe(document.body, changes);
  });
  return () => page.evaluate(() => (window as unknown as { __osSeen: [number, number][] }).__osSeen);
}

/** Until the browser has drawn `count` more pictures, however long a slow machine takes for them. */
const pictures = (page: Page, count: number) =>
  page.evaluate(async (more) => {
    for (let drawn = 0; drawn < more; drawn += 1) await new Promise(requestAnimationFrame);
  }, count);

test('a booking pressed before its script is here opens at once, once, and nothing blinks', async ({ page }, info) => {
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(SHARED, async (route) => {
    await held;
    await route.continue();
  });
  const list = await withBooking(page, `Later ${tagOf('en', info)}`);
  await page.goto(list);
  await entry(page).focus();
  const seen = await watchDialogs(page);
  await entry(page).click();
  await expect(dialog(page)).toHaveAccessibleName(t('app.booking.title'));
  await expect(dialog(page)).toContainText(t('app.loading'));
  expect(await focusInDialog(page)).toBe(true);
  // Wholly there before the rest comes.
  await expect.poll(async () => (await seen()).at(-1)).toEqual([1, 1]);
  await pictures(page, 3);
  arrive();
  await expect(dialog(page)).toContainText('Point 1 of the agenda');
  await expect(dialog(page)).toHaveAccessibleName('Ada');
  await expect(dialog(page)).toHaveCount(1);
  expect(await focusInDialog(page)).toBe(true);
  await pictures(page, 3);
  const all = await seen();
  const there = all.slice(all.findIndex(([dialogs, behind]) => dialogs === 1 && behind === 1));
  expect(there.filter(([dialogs, behind]) => dialogs !== 1 || behind < 1)).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
  await expect(page).toHaveURL(list);
});

test('a booking over its room, both opened by the address: Escape closes one and then the other', async ({
  page,
}, info) => {
  let arrive = () => {};
  const list = await withBooking(page, `Both ${tagOf('en', info)}`);
  await page.goto(list);
  const booking = new URL((await entry(page).getAttribute('href')) ?? '', page.url()).searchParams.get('booking');
  const home = list.replace(/\/bookings$/, '');
  await page.goto(home);
  const room = new URL((await entry(page).getAttribute('href')) ?? '', page.url()).searchParams.get('resource');
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(SHARED, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${home}?resource=${room}&booking=${booking}`);
  await expect(dialog(page)).toContainText(t('app.loading'));
  // The page behind them, where the focus went.
  await expect(heading(page)).toHaveText(t('products.equipment.page.home'));
  arrive();
  await expect(dialog(page)).toContainText('Point 1 of the agenda');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`${home}?resource=${room}`);
  await expect(dialog(page)).toHaveAccessibleName('Ada');
  await expect.poll(() => focusInDialog(page)).toBe(true);
  // The first one fades out for a moment, and as long as it does it is the one that Escape is for (MUI's `useModal`).
  await expect(page.locator('.MuiDialog-root')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(page).toHaveURL(home);
});

test('on a slow line each page says that it is loading, never a text’s internal name', async ({ page }, info) => {
  const list = await withBooking(page, `Slow ${tagOf('en', info)}`);
  await page.route(SCRIPT, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await page.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { __osTexts: seen });
    new MutationObserver(() => {
      for (const word of document.body?.textContent?.match(/\b(?:app|ui|products)\.[\w.]+/g) ?? []) seen.add(word);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(list, { waitUntil: 'commit' });
  await expect(page.locator('main [aria-busy="true"]').first()).toBeVisible();
  await expect(entry(page)).toBeVisible();
  await expect(heading(page)).toBeFocused();
  await entry(page).click();
  await expect(dialog(page)).toContainText('Point 1 of the agenda');
  const names = await page.evaluate(() => [...(window as unknown as { __osTexts: Set<string> }).__osTexts]);
  expect(names).toEqual([]);
});

test('without a connection the dialog says so, and "Try again" brings what is in it', async ({ page }, info) => {
  let offline = true;
  await page.route(SHARED, (route) => (offline ? route.abort() : route.continue()));
  const list = await withBooking(page, `Offline ${tagOf('en', info)}`);
  await page.goto(list);
  await entry(page).click();
  await expect(dialog(page).getByRole('alert')).toHaveText(t('app.notLoaded.part'));
  await expect(page.getByText(t('app.newVersion.text'))).toHaveCount(0);
  offline = false;
  await dialog(page)
    .getByRole('button', { name: t('app.retry'), exact: true })
    .click();
  await expect(dialog(page)).toContainText('Point 1 of the agenda');
  await expect(page).toHaveURL(/\?booking=/);
});

/** What the server answers for a file only the version before had (web/static.py). */
const gone = (route: Route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });

test('in a tab open while the server was updated, what came ahead still opens', async ({ page }, info) => {
  const list = await withBooking(page, `Before ${tagOf('en', info)}`);
  await page.goto(list);
  await expect(entry(page)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.route(SCRIPT, gone);
  await entry(page).click();
  await expect(dialog(page)).toContainText('Point 1 of the agenda');
});

test('what didn’t come before the update says so, and "Try again" opens it in the new version', async ({
  page,
}, info) => {
  let updated = true;
  await page.route(SHARED, (route) => (updated ? gone(route) : route.continue()));
  const list = await withBooking(page, `After ${tagOf('en', info)}`);
  await page.goto(list);
  await entry(page).click();
  await expect(dialog(page).getByRole('alert')).toHaveText(t('app.notLoaded.part'));
  updated = false;
  let loads = 0;
  page.on('load', () => {
    loads += 1;
  });
  await dialog(page)
    .getByRole('button', { name: t('app.retry'), exact: true })
    .click();
  await expect(dialog(page)).toContainText('Point 1 of the agenda');
  await expect(page).toHaveURL(/\?booking=/);
  expect(loads).toBeLessThanOrEqual(1); // where the browser remembers that it failed, the app comes anew, once
});

test('the product the address leads to is asked for while the organization’s products are read', async ({
  page,
}, info) => {
  const list = await withBooking(page, `Soon ${tagOf('en', info)}`);
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(/\/api\/app\/v1\/products$/, async (route) => {
    await held;
    await route.continue();
  });
  const asked = page.waitForRequest(EVERYONE);
  await page.goto(list, { waitUntil: 'commit' });
  await asked;
  answer();
  await expect(entry(page)).toBeVisible();
});
