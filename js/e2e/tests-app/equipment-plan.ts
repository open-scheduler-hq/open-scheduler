/** Equipment for the tests of its pages with a plan, Rooms and All bookings, and drawing on their timeline. */
import type { Locator, Page } from '@playwright/test';
import type { Api } from './api';
import { expect } from './fixtures';
import { germanOrganization } from './products';
import type { textsOf } from './texts';
import { row } from './timeline';

export const ZONE = 'Europe/Berlin';
export const PLUGIN = '/plugins/products/equipment';
const ALL_DAY = [{ start: '00:00', end: '24:00' }];
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, ALL_DAY]));
export const ROOMS = ['Ada', 'Turing'] as const;
export const INSTRUMENT = 'Microscope';

export const todayHere = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());

/** Equipment with two meeting rooms and an instrument at its site, open day and night. */
export async function shop(alice: Api, name: string, language: 'en' | 'de') {
  const organization = await germanOrganization(alice, name, language, ZONE);
  await alice.app('POST', '/products/products.equipment', { answers: {} }, organization);
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  const equipment = await library<{
    workspace_id: string;
    categories: { resource_type_id: string; booking_type_id: string; preset: string }[];
  }>('GET', PLUGIN);
  const { calendar_id } = await library<{ calendar_id: string }>('PUT', `${PLUGIN}/hours`, { weeks: [{ days: WEEK }] });
  await library('PATCH', `/calendars/${calendar_id}`, { holidays: [] });
  const nodes = await library<{ id: string; parent_id: string | null; resource_id: string | null; label: string }[]>(
    'GET',
    `/workspaces/${equipment.workspace_id}/nodes`,
  );
  const site = nodes.find((node) => node.parent_id === null && node.resource_id === null);
  if (!site) throw new Error('Equipment has no site');
  const add = async (item: string, preset: string, more: { parent_id?: string; capacity?: number } = {}) => {
    const category = equipment.categories.find((found) => found.preset === preset);
    const body = { category_id: category?.resource_type_id, name: item, parent_id: site.id, ...more };
    const { id } = await library<{ id: string }>('POST', `${PLUGIN}/items`, body);
    return { id, type: category?.booking_type_id, category: category?.resource_type_id };
  };
  const rooms = [await add(ROOMS[0], 'room'), await add(ROOMS[1], 'room')] as const;
  const instrument = await add(INSTRUMENT, 'instrument');
  const place = { site: site.label, siteId: site.id };
  return { organization, workspace: equipment.workspace_id, ...place, rooms, instrument, add, library };
}

/** What stands on the page is no wider than the screen, so nothing scrolls sideways but the timeline itself. */
export async function fits(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

/**
 * Draws on `item`'s row in the day view, from `from` to `to`, hours of the morning (8.1 is six minutes past eight),
 * once the timeline stands still: the same place three times in a row, as another day scrolls in.
 */
export async function drawHours(page: Page, item: string, from: number, to: number): Promise<void> {
  const hour = page
    .locator('os-timeline .b-sch-header-time-axis-cell')
    .filter({ hasText: new RegExp(`^\\s*${Math.floor(from)} AM\\s*$`) })
    .first();
  let [last, same] = ['', 0];
  let at = { from: 0, to: 0, y: 0 };
  await expect(async () => {
    const [cell, line] = [await hour.boundingBox(), await (await row(page, item)).boundingBox()];
    if (!cell || !line) throw new Error(`no ${item} at ${from} on screen`);
    const x = (time: number) => cell.x + (time - Math.floor(from)) * cell.width;
    at = { from: x(from), to: x(to), y: line.y + line.height / 2 };
    const now = Object.values(at).map(Math.round).join();
    same = now === last ? same + 1 : 1;
    last = now;
    expect(same, 'the timeline still moves').toBeGreaterThanOrEqual(3);
  }).toPass({ intervals: [100], timeout: 10_000 });
  await page.mouse.move(at.from, at.y);
  await page.mouse.down();
  await page.mouse.move(at.to, at.y, { steps: 8 });
  await page.mouse.up();
}

/** `part`'s middle, and where it ends, once it is on screen and stands still. */
export async function still(part: Locator): Promise<{ x: number; y: number; right: number; bottom: number }> {
  let last = '';
  let same = 0;
  let at = { x: 0, y: 0, right: 0, bottom: 0 };
  await part.scrollIntoViewIfNeeded();
  await expect(async () => {
    const box = await part.boundingBox();
    if (!box) throw new Error('not on screen');
    at = {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      right: box.x + box.width,
      bottom: box.y + box.height,
    };
    const now = Object.values(at).map(Math.round).join();
    same = now === last ? same + 1 : 1;
    last = now;
    expect(same, 'it still moves').toBeGreaterThanOrEqual(3);
  }).toPass({ intervals: [100], timeout: 10_000 });
  return at;
}

/** Drags with the mouse from one place to another. */
export async function dragTo(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

/**
 * The menu "Export CSV" and "Subscribe" are in beside the page's title, in a window that has it: on a phone, and where
 * the title's line is short (the app's plan-buttons.tsx); null where they are buttons.
 */
export function planMenu(page: Page, t: ReturnType<typeof textsOf>): Locator | null {
  const width = page.viewportSize()?.width ?? 0;
  if (width >= 1440 || (width >= 600 && width < 1200)) return null;
  return page.locator('[data-page-actions]').getByRole('button', { name: t('app.equipment.plan.menu'), exact: true });
}

/**
 * Presses "Export CSV" (`ui.csv.export`) or "Subscribe" (`ui.ics.subscribe`) beside the page's title, in the menu both
 * are in or as a button of its own. The answer is the button that has the focus again afterwards.
 */
export async function pressPlanButton(page: Page, t: ReturnType<typeof textsOf>, key: string): Promise<Locator> {
  const menu = planMenu(page, t);
  if (!menu) {
    const button = page.locator('[data-page-actions]').getByRole('button', { name: t(key), exact: true });
    await button.click();
    return button;
  }
  await menu.click();
  await expect(page.getByRole('menuitem')).toHaveText([t('ui.csv.export'), t('ui.ics.subscribe')]);
  await page.getByRole('menuitem', { name: t(key), exact: true }).click();
  return menu;
}
