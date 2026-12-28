/**
 * A page that shows a timeline or a calendar gives it the window: the title, what narrows the plan and the buttons
 * share one line over it, and it reaches to the window's end whatever stands above it, so its rows scroll and not the
 * page. On a phone the line takes more than one, and the plan still ends over the bar.
 */
import type { Page } from '@playwright/test';
import { asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, tagOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const ZONE = 'Europe/Berlin';
const PLANS = 'os-timeline, os-calendar, os-list';

/** Leave, Equipment with a room, and Planning, with one person who isn't the reader: so the notice about it shows. */
async function company(page: Page, name: string, language: 'en' | 'de') {
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, name, language, ZONE);
  for (const product of ['leave', 'equipment', 'planning']) {
    await alice.app('POST', `/products/products.${product}`, { answers: {} }, organization);
  }
  const library = <R>(method: string, path: string, body?: unknown) =>
    alice.library<R>(method, path, body, organization);
  await library('POST', '/plugins/products/people', { name: 'Nora Vogt', fields: {} });
  const equipment = await library<{ categories: { resource_type_id: string; preset: string }[] }>(
    'GET',
    '/plugins/products/equipment',
  );
  const rooms = equipment.categories.find((category) => category.preset === 'room');
  await library('POST', '/plugins/products/equipment/items', { category_id: rooms?.resource_type_id, name: 'Ada' });
  const own = { name: 'Studio', description: 'Who works on what, and when', time_zone: ZONE };
  return { organization, workspace: (await library<{ id: string }>('POST', '/workspaces', own)).id };
}

/** Where the plan stands in the window, once it stands still, and how much the page scrolls either way. */
async function measured(page: Page) {
  const plan = page.locator(PLANS).filter({ visible: true });
  await expect(plan).toHaveCount(1);
  let last = '';
  let found = { top: 0, bottom: 0, window: 0, down: 0, across: 0, floor: 0 };
  await expect(async () => {
    found = await plan.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      const { scrollHeight, scrollWidth, clientWidth } = document.documentElement;
      const bar = [...document.querySelectorAll('nav')].map((nav) => nav.getBoundingClientRect());
      const phone = bar.find((box) => box.width >= clientWidth && box.bottom >= innerHeight - 1);
      return {
        top: Math.round(top),
        bottom: Math.round(bottom),
        window: innerHeight,
        down: scrollHeight - innerHeight,
        across: scrollWidth - clientWidth,
        floor: Math.round(phone ? phone.top : innerHeight),
      };
    });
    const now = JSON.stringify(found);
    const same = now === last;
    last = now;
    expect(same, now).toBe(true);
  }).toPass({ intervals: [300], timeout: 15_000 });
  return found;
}

test('the timelines and calendars have the window but for a line above them', async ({ page }, info) => {
  const german = info.project.name === 'german';
  const language = german ? 'de' : 'en';
  const t = textsOf(language);
  await signIn(page, PEOPLE.alice, t);
  const { organization, workspace } = await company(page, `Plan room ${tagOf(language, info)}`, language);
  const phone = (page.viewportSize()?.width ?? 1400) < 600;
  // The header is 57 px high. Under it, on a desktop: one line, and what the page has to say besides.
  const pages: [path: string, desktop: number, phone?: number][] = [
    ['equipment/calendar?show=timeline', 185, 340],
    ['equipment/calendar?show=calendar', 185, 340],
    ['leave/calendar', 190], // with the notice that the reader isn't in People
    ['planning', 175], // with the checklist
    // With an AI that books, which another test may have set up, "Describe it" is there and the hint under it.
    [`w/${workspace}?view=timeline`, 150, 330],
    [`w/${workspace}?view=calendar`, 150, 330],
    [`w/${workspace}?view=list`, 150, 330],
  ];
  for (const [path, desktop, narrow] of pages) {
    await page.goto(`/o/${organization}/${path}`);
    const plan = await measured(page);
    const said = `${path}: ${JSON.stringify(plan)}`;
    expect.soft(plan.across, said).toBeLessThanOrEqual(0);
    const top = phone ? narrow : desktop;
    if (top !== undefined) expect.soft(plan.top, said).toBeLessThanOrEqual(top);
    // Down to the window's end, or a phone's bar, but for the page's edge.
    expect.soft(plan.floor - plan.bottom, said).toBeLessThanOrEqual(phone ? 40 : 24);
    // The open roles stand under the Schedule: it is the one page with more to scroll to.
    if (phone || path === 'planning') continue;
    expect.soft(plan.floor - plan.bottom, said).toBeGreaterThanOrEqual(0);
    expect.soft(plan.down, said).toBeLessThanOrEqual(0);
  }
});
