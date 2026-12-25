/**
 * The switch between light, dark and auto (M11 spec §3), in Chromium, Firefox and, as an iPhone, WebKit: at the top
 * right of every page, on a phone in the person's menu once signed in. The whole page follows it, the timeline too; the
 * browser remembers the choice, other tabs follow, and Auto follows the system. A choice nobody knows is Auto, and a
 * browser that refuses its storage still switches for the visit.
 */
import type { Locator, Page } from '@playwright/test';
import { PEOPLE } from './api';
import { expect, test, watch } from './fixtures';
import { leaveOrganization } from './products';
import { personMenu, signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
/** Where the browser keeps the choice (js/app-web/src/theme/mode.ts). */
const MODE_KEY = 'os-mode';

type Mode = 'light' | 'dark' | 'system';
const word = (mode: Mode) => t(`app.mode.${mode}`);
const named = (mode: Mode) => `${t('app.mode.label')}: ${word(mode)}`;

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1400) < 600;
const html = (page: Page) => page.locator('html');
const shows = (page: Page, scheme: 'light' | 'dark') => expect(html(page)).toHaveAttribute('data-scheme', scheme);

/** The menu with the three choices, opened: the switch's own; signed in on a phone, the person's (`person`). */
async function choices(page: Page, person?: string): Promise<Locator> {
  if (person && isPhone(page)) return personMenu(page, person);
  await page
    .getByRole('banner')
    .getByRole('button', { name: new RegExp(`^${t('app.mode.label')}: `) })
    .click();
  return page.getByRole('menu', { name: new RegExp(`^${t('app.mode.label')}: `) });
}

async function choose(page: Page, mode: Mode, person?: string): Promise<void> {
  await (await choices(page, person)).getByRole('menuitemradio', { name: word(mode), exact: true }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

/** How light the ground under an element is, from 0 to 1: its own, or that of the first part around it with one. */
const groundOf = (part: Locator) =>
  part.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no canvas');
    for (let at: Element | null = element; at; ) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(at).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      if (a > 127) return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const parent: Node | null = at.parentNode;
      at = parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
    }
    return 1;
  });

test('the switch turns the page and its timeline, is remembered, and Auto follows the system', async ({
  page,
}, info) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const organization = await leaveOrganization(`Mode ${info.project.name}${info.retry}-${info.repeatEachIndex}`);
  await signIn(page, PEOPLE.alice, t);
  await page.goto(`/o/${organization}/leave/calendar`);
  // The bookings' rows, wherever Bryntum paints their ground.
  const plan = page.locator('os-timeline .b-grid-body-container, os-calendar .b-calendar').first();
  await expect(plan).toBeVisible();
  await shows(page, 'light');
  expect(await groundOf(plan)).toBeGreaterThan(0.9);

  const menu = await choices(page, 'Alice');
  await expect(menu.getByRole('menuitemradio')).toHaveText([word('light'), word('dark'), word('system')]);
  await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveText(word('system'));
  await menu.getByRole('menuitemradio', { name: word('dark'), exact: true }).click();
  await shows(page, 'dark');
  await expect.poll(() => groundOf(plan)).toBeLessThan(0.2);
  // The header stands on the page's own ground.
  expect(await groundOf(page.getByRole('banner'))).toBeCloseTo(await groundOf(page.getByRole('main')), 3);

  await page.reload();
  await expect(plan).toBeVisible();
  await shows(page, 'dark');
  await expect.poll(() => groundOf(plan)).toBeLessThan(0.2);
  if (!isPhone(page)) {
    await expect(page.getByRole('banner').getByRole('button', { name: named('dark'), exact: true })).toBeVisible();
  }

  await choose(page, 'system', 'Alice');
  await shows(page, 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shows(page, 'dark');
  await expect.poll(() => groundOf(plan)).toBeLessThan(0.2);
  await page.emulateMedia({ colorScheme: 'light' });
  await shows(page, 'light');
  await expect.poll(() => groundOf(plan)).toBeGreaterThan(0.9);
});

test('another tab follows', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/sign-in');
  const other = await page.context().newPage();
  await watch(other);
  await other.emulateMedia({ colorScheme: 'light' });
  await other.goto('/forgot-password');
  await choose(other, 'dark');
  await shows(page, 'dark');
  await expect(page.getByRole('button', { name: named('dark'), exact: true })).toBeVisible();
  await other.close();
});

test('a choice nobody knows is Auto, and follows the system without a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key as string, value as string),
    [MODE_KEY, 'purple'],
  );
  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: named('system'), exact: true })).toBeVisible();
  await shows(page, 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shows(page, 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await shows(page, 'light');
});

test('it switches for this visit where the browser refuses its storage', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
  });
  await page.goto('/sign-in');
  await shows(page, 'light');
  await choose(page, 'dark');
  await shows(page, 'dark');
  await expect(page.getByRole('button', { name: named('dark'), exact: true })).toBeVisible();
});

test('it stands at the top right of the pages outside the frame, at every width', async ({ page }) => {
  for (const path of ['/sign-in', '/forgot-password', '/reset-password', '/verify-email', '/invitation']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const width of [320, 599, 600, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const box = await page.getByRole('button', { name: named('system'), exact: true }).boundingBox();
      const said = `${path} at ${width}: ${JSON.stringify(box)}`;
      if (!box) throw new Error(said);
      expect(box.y + box.height, said).toBeLessThanOrEqual(56);
      expect(box.x + box.width, said).toBeLessThanOrEqual(width);
      expect(box.x + box.width, said).toBeGreaterThanOrEqual(width - 20);
      expect(Math.round(box.width), said).toBe(Math.round(box.height));
    }
  }
});

test('signed in it is in the header from 600 px on, and below in the person’s menu', async ({ page }) => {
  await signIn(page, PEOPLE.alice, t);
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const inHeader = page.getByRole('banner').getByRole('button', { name: named('system'), exact: true });
  for (const [width, there] of [
    [600, 1],
    [599, 0],
    [1440, 1],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await expect(inHeader).toHaveCount(there);
    const menu = await personMenu(page, 'Alice');
    await expect(menu.getByRole('menuitemradio')).toHaveCount(there ? 0 : 3);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
  }
});
