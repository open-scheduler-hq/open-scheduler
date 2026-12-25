/**
 * A phone in German, 360 px wide and the narrowest, 320 px (M10 spec §2.4, M11 spec §3), light and dark. Hanna, Leave's
 * HR, has both counts in the header: a request waiting for her (Lena's, whose manager has no account, so it goes to HR)
 * and the notice of it, unread. On Leave's home page the header keeps one line: it is as high as one, every part shares
 * one row, none lies over another, nothing runs past the screen's edge, and the approvals and the bell keep their names
 * with their counts. On Planning's Schedule a long German name takes two lines in the names' column instead of
 * one cut after a few letters.
 */
import type { Locator, Page } from '@playwright/test';
import { addDays, approvable, asPerson, every, invite, PEOPLE, person, signedIn, unread } from './api';
import { expect, test } from './fixtures';
import { cutNames, giveRole, pageOf, productWorkspace, startOfDay, workingMonday } from './products';
import { personMenu, signIn } from './session';
import { textsOf } from './texts';
import { treeRows } from './timeline';

const t = textsOf('de');
const ZONE = 'Europe/Berlin';
const LEAVE = 'products.leave';
const PLANNING = 'products.planning';
const LONG_NAME = 'Friederike Schwarzenberger-Hohenstein';
const PHONE = { locale: 'de-DE', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true } as const;

test.use(PHONE);

/** The header's height, and its parts from left to right: on one row, and where each begins and ends. */
async function headerLine(page: Page) {
  return page.getByRole('banner').evaluate((header) => {
    const parts = [...(header.firstElementChild?.children ?? [])]
      .map((child) => ({
        name: child.getAttribute('aria-label') ?? child.textContent,
        box: child.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    return {
      height: header.getBoundingClientRect().height,
      oneRow: Math.max(...parts.map(({ box }) => box.top)) < Math.min(...parts.map(({ box }) => box.bottom)),
      names: parts.map(({ name }) => name),
      over: parts.filter(({ box }, at) => at > 0 && box.left < (parts[at - 1]?.box.right ?? 0) - 0.5).length,
      right: Math.max(...parts.map(({ box }) => box.right)),
      page: document.documentElement.scrollWidth,
    };
  });
}

/** The lines a name's text shows in its cell: those of its text that start inside the cell's box. */
async function shownLines(cell: Locator) {
  return cell.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const tops = new Set(
      [...range.getClientRects()].filter((rect) => rect.top < box.bottom - 1).map((rect) => Math.round(rect.top)),
    );
    const style = getComputedStyle(element);
    return { lines: tops.size, height: box.height, lineHeight: Number.parseFloat(style.lineHeight) || 0 };
  });
}

test('the person’s menu stays inside the narrowest phone, however long an organization’s name is', async ({
  page,
}, info) => {
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  const long = `Interkommunaler Zweckverband für Wasserversorgung ${tag}`;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: long })).id;
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/o/${organization}`);
  const menu = await personMenu(page, 'Alice');
  await expect(menu.getByRole('menuitem', { name: long })).toBeVisible();
  const box = await menu.locator('xpath=..').boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
});

test('the settings on a phone say which organization a section is of', async ({ page }, info) => {
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  const name = `Werk ${tag}`;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name })).id;
  await page.goto(`/o/${organization}/settings/notifications`);
  const sections = page.getByRole('navigation', { name: t('app.settings.title') });
  await expect(sections.getByRole('link', { name: t('app.settings.notifications') })).toBeInViewport();
  const title = sections.getByRole('heading', { name });
  await expect(title).toBeInViewport({ ratio: 0.95 });
  expect((await title.boundingBox())?.width ?? 0).toBeGreaterThan(40); // seen, not only read out
  // It stays in view further on too, and the open link, longer than the room beside it, begins after it.
  await sections.getByRole('link', { name: t('app.settings.substitutes') }).click();
  await expect(page).toHaveURL(/\/settings\/substitutes$/);
  const open = sections.locator('[aria-current="page"]');
  await expect(open).toBeInViewport({ ratio: 0.6 });
  await expect(title).toBeInViewport({ ratio: 0.95 });
  const [from, to] = [await title.boundingBox(), await open.boundingBox()];
  expect((from?.x ?? 0) + (from?.width ?? 0)).toBeLessThanOrEqual((to?.x ?? 0) + 1);
});

test('a phone in German: the header on one line with both counts, light and dark; a long name on two lines', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow();
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = (await alice.app<{ id: string }>('POST', '/organizations', { name: `Telefon ${tag}` })).id;
  await alice.app(
    'PATCH',
    '/organization',
    { country: 'DE', region: 'BY', time_zone: ZONE, language: 'de' },
    organization,
  );
  await alice.app('POST', `/products/${LEAVE}`, { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const locations = await library<{ items: { id: string }[] }>('GET', '/plugins/products/locations');
  const add = (name: string, fields: Record<string, unknown> = {}) =>
    library<{ id: string; calendar_id: string }>('POST', '/plugins/products/people', {
      name,
      fields: { location: locations.items[0]?.id, joined: '2020-01-01', ...fields },
    });
  const paula = await add('Paula');
  const lena = await add('Lena', { manager: paula.id });
  const lenaAccount = person(`Lena-phone-${tag}`);
  await library('POST', `/plugins/products/people/${lena.id}/link`, {
    user_id: await invite(alice, organization, lenaAccount),
  });
  const leave = await productWorkspace(alice, organization, LEAVE);
  const hr = person(`Hanna-phone-${tag}`);
  await giveRole(alice, organization, LEAVE, 'hr', await invite(alice, organization, hr), leave);

  // Lena asks for a day off; her manager has no account, so it waits for HR, who is told.
  const lenaApi = await signedIn(lenaAccount);
  const vacation = (
    await every<{ id: string; name: string }>(lenaApi, `/booking-types?workspace_id=${leave}&limit=100`, organization)
  ).find((type) => type.name === 'Urlaub');
  if (!vacation) throw new Error('Leave has no vacation');
  const day = await workingMonday(alice, { organization, calendar: lena.calendar_id });
  await lenaApi.library(
    'POST',
    '/bookings',
    {
      booking_type_id: vacation.id,
      start: startOfDay(day, ZONE),
      end: startOfDay(addDays(day, 1), ZONE),
      resources: [{ resource_id: lena.id }],
    },
    organization,
  );
  await lenaApi.request.dispose();
  const hanna = await pageOf(browser, { ...PHONE, baseURL }, hr, t);
  const hrApi = await asPerson(hanna);
  await expect.poll(() => approvable(hrApi, organization), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect.poll(() => unread(hrApi, organization), { timeout: 20_000 }).toBeGreaterThan(0);

  const { instance_name: instance } = await hrApi.app<{ instance_name: string }>('GET', '/status');
  for (const width of [360, 320]) {
    await hanna.setViewportSize({ width, height: 740 });
    for (const scheme of ['light', 'dark'] as const) {
      await hanna.emulateMedia({ colorScheme: scheme });
      await hanna.goto(`/o/${organization}/leave`);
      await expect(hanna.getByRole('heading', { level: 1 })).toHaveText('Mein Urlaub');
      const header = hanna.getByRole('banner');
      // Both counts, each in the name of its link.
      await expect(header.getByRole('link', { name: /^Genehmigungen, \d+ offen$/ })).toBeVisible();
      await expect(header.getByRole('link', { name: /^Benachrichtigungen, \d+ ungelesen$/ })).toBeVisible();
      await expect(header.getByRole('button', { name: hr.name, exact: true })).toBeVisible();
      const measured = await headerLine(hanna);
      const said = `${width} px, ${scheme}: ${JSON.stringify(measured)}`;
      // The mark, the product, approvals, the bell, the person.
      expect(measured.names, said).toEqual([
        instance,
        'Urlaub',
        expect.stringMatching(/^Genehmigungen/),
        expect.stringMatching(/^Benachrichtigungen/),
        hr.name,
      ]);
      expect(measured.oneRow, said).toBe(true);
      expect(measured.over, said).toBe(0);
      expect(measured.height, said).toBeLessThanOrEqual(57);
      expect(measured.right, said).toBeLessThanOrEqual(width);
      expect(measured.page, said).toBeLessThanOrEqual(width);
      // The bar's names are read whole.
      const bar = hanna.getByRole('navigation', { name: t('app.nav.label') });
      await expect(bar.getByRole('link', { name: 'Mein Urlaub', exact: true })).toBeVisible();
      expect(await cutNames(bar), said).toEqual([]);
    }
  }
  await hanna.context().close();

  // Planning, and someone with a long name in a team: on the Schedule the name takes two lines.
  await alice.app('POST', `/products/${PLANNING}`, { answers: { teams: ['Entwicklung'] } }, organization);
  const { items: types } = await library<{
    items: { field_defs: { key: string; options: { value: string; label: string }[] | null }[] }[];
  }>('GET', '/resource-types?external_id=products.person');
  const team = types[0]?.field_defs
    .find((def) => def.key === 'team')
    ?.options?.find((option) => option.label === 'Entwicklung');
  if (!team) throw new Error('Planning made no team');
  await add(LONG_NAME, { team: team.value });
  await page.goto(`/o/${organization}/planning`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Einsatzplan');
  const name = treeRows(page).filter({ hasText: LONG_NAME }).locator('.b-tree-cell-value');
  await expect(name).toBeVisible({ timeout: 30_000 });
  await name.scrollIntoViewIfNeeded();
  const shown = await shownLines(name);
  expect(shown.lines, JSON.stringify(shown)).toBe(2);
  expect(shown.height, JSON.stringify(shown)).toBeGreaterThan(1.5 * shown.lineHeight);
  // The team's one word, beside its arrow, is read whole.
  const teamName = treeRows(page)
    .filter({ hasText: /^\s*Entwicklung\s*$/ })
    .locator('.b-tree-cell-value');
  expect(await teamName.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
});
