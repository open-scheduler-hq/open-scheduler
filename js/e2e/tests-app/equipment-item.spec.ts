/**
 * The page a printed QR code opens for an item of Equipment & rooms (js/app-web/src/pages/resource.tsx), in Chromium,
 * where a unit test can't measure it: what the item is stands in its place while the rest is still read, and stays
 * there as that and the picture come, on a desktop and on a phone; and "Book" is in view on a phone, over the bar at its
 * foot, below a long name and a notice (on the smallest phone a short name) and above a long description, and still
 * once its days and times are opened and closed again.
 */
import type { Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { PNG } from './templates';
import { textsOf } from './texts';

const LONG = 'Canon EOS R5 Mark II with the 24–105 mm travel lens and two batteries';
const ABOUT = [
  'For portraits, events and short films, with a strap, a charger and a card of 128 GB in the bag. ',
  'Please charge both batteries and empty the card before you return it.',
  '\n\nThe lens stays on the camera: dust on the sensor costs a day at the repair shop.',
].join('');

/** Equipment in an organization of Alice's: a camera with a picture and a field, two tripods without; all described. */
async function shop(alice: Api, name: string) {
  const organization = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R = { id: string }>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const equipment = await library<{
    workspace_id: string;
    categories: { resource_type_id: string; preset: string }[];
  }>('GET', '/plugins/products/equipment');
  const category_id = equipment.categories.find(({ preset }) => preset === 'loan')?.resource_type_id;
  const site = await library('POST', `/workspaces/${equipment.workspace_id}/nodes`, { label: 'Media room' });
  const picture = await alice.library<{ id: string }>('POST', '/files', PNG, organization);
  const items = '/plugins/products/equipment/items';
  const camera = await library('POST', items, {
    category_id,
    name: LONG,
    parent_id: site.id,
    description: ABOUT,
    fields: { image: picture.id, serial_number: 'CN-1' },
  });
  const tripods = await library('POST', items, {
    category_id,
    name: 'Tripod',
    parent_id: site.id,
    description: ABOUT,
    capacity: 2,
  });
  for (const { id } of [camera, tripods]) {
    await library('POST', `${items}/${id}/out-of-service`, { amount: 1, note: 'The strap is torn.' });
  }
  return { organization, camera: camera.id, tripods: tripods.id };
}

/** Holds back what the page asks for at `address` until the answer is let go. */
async function held(page: Page, address: RegExp): Promise<() => void> {
  let letGo: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  await page.route(address, async (route) => {
    await wait;
    await route.continue();
  });
  return letGo;
}

/** Where the name, the head and each of its parts stand: a line for each. */
const places = (page: Page) =>
  page.evaluate(() => {
    const parts = [...document.querySelectorAll('main h1, .item-head, .item-head > *, .item-head > :last-child *')];
    return parts.map((part) => {
      const { x, y, width, height } = part.getBoundingClientRect();
      return `${part.tagName} ${part.textContent}: ${[x, y, width, height].map(Math.round).join(' ')}`;
    });
  });

const t = textsOf('en');

test.describe('what the item is', () => {
  test.use({ locale: 'en-US' });

  for (const [screen, viewport] of [
    ['a desktop', { width: 1400, height: 800 }],
    ['a phone', { width: 390, height: 844 }],
  ] as const) {
    test(`stays in its place while the rest comes, on ${screen}`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      await signIn(page, PEOPLE.alice, t);
      const made = await shop(await asPerson(page), `Still ${viewport.width} ${tagOf('en', info)}`);
      const book = page.getByRole('button', { name: t('app.equipment.item.book'), exact: true });
      for (const [item, name] of [
        [made.camera, LONG],
        [made.tripods, 'Tripod'],
      ] as const) {
        const answer = await held(page, /\/equipment\/items\/[^/?]+$/);
        const picture = await held(page, /\/api\/v1\/files\//);
        await page.goto(`/o/${made.organization}/r/${item}`);
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
        const head = page.locator('.item-head');
        await expect(head).toContainText('Media room');
        await expect(book).toHaveCount(0);
        const before = await places(page);
        expect(before.length).toBeGreaterThan(5);

        answer();
        await expect(book).toBeVisible();
        expect(await places(page)).toEqual(before);

        picture();
        await expect(head.locator('img')).toHaveCount(item === made.camera ? 1 : 0);
        expect(await places(page)).toEqual(before);
        await page.unrouteAll({ behavior: 'wait' });
      }
    });
  }
});

for (const [language, viewport, item] of [
  ['en', { width: 390, height: 844 }, 'camera'],
  ['en', { width: 375, height: 667 }, 'camera'],
  ['de', { width: 320, height: 640 }, 'tripods'],
] as const) {
  test.describe(`on a phone of ${viewport.width} × ${viewport.height}`, () => {
    test.use({ viewport, locale: language === 'de' ? 'de-DE' : 'en-US', hasTouch: true, isMobile: true });

    test('“Book” is in view below the name and a notice', async ({ page }, info) => {
      const words = textsOf(language);
      await signIn(page, PEOPLE.alice, words);
      const made = await shop(await asPerson(page), `Book ${viewport.width} ${tagOf(language, info)}`);
      await page.goto(`/o/${made.organization}/r/${made[item]}`);
      await expect(page.getByText('The strap is torn.')).toBeVisible();
      const book = page.getByRole('button', { name: words('app.equipment.item.book'), exact: true });
      const bar = page.getByRole('navigation', { name: words('app.nav.label') });
      /** How far "Book" ends above the bar at the window's foot. */
      const room = async () => {
        const [button, foot] = [await book.boundingBox(), await bar.boundingBox()];
        if (!button || !foot) throw new Error('no button, or no bar');
        return Math.round(foot.y - button.y - button.height);
      };
      expect(await room()).toBeGreaterThanOrEqual(0);
      const [about, button] = [await page.getByText(ABOUT.slice(0, 40)).boundingBox(), await book.boundingBox()];
      expect(about?.y).toBeGreaterThan(button?.y ?? Number.POSITIVE_INFINITY);

      const when = page
        .getByRole('group', { name: words('app.equipment.item.when') })
        .getByRole('button')
        .first();
      const day = page.getByLabel(words('app.equipment.find.startDay'), { exact: true });
      await expect(day).toBeHidden();
      await when.click();
      await expect(day).toBeVisible();
      await when.click();
      await expect(day).toBeHidden();
      expect(await room()).toBeGreaterThanOrEqual(0);
    });
  });
}
