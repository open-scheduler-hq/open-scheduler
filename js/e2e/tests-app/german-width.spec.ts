/**
 * What stands on the app's pages has room in German, whose words are longer: beside the navigation on a small laptop,
 * at 1024 px, and at 900, the narrowest window that shows the navigation beside the page; and on a phone.
 */
import type { Page } from '@playwright/test';
import { type Api, PEOPLE, signedIn } from './api';
import { expect, test } from './fixtures';
import { measured } from './look';
import { germanOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('de');
test.use({ locale: 'de-DE', viewport: { width: 1024, height: 768 } });

/** Leave and Equipment & rooms in an organization of Alice's, with people of a team, one of whom joined in the year. */
async function organization(alice: Api, name: string): Promise<string> {
  const org = await germanOrganization(alice, name, 'de', 'Europe/Berlin');
  await alice.app('POST', '/products/products.leave', { answers: {} }, org);
  await alice.app('POST', '/products/products.equipment', { answers: {} }, org);
  const library = <R>(method: string, path: string, body?: unknown) => alice.library<R>(method, path, body, org);
  const { items } = await library<{
    items: { id: string; field_defs: { key: string; options: unknown[] | null }[] }[];
  }>('GET', '/resource-types?external_id=products.person');
  const type = items[0];
  if (!type) throw new Error('People has no person type');
  await library('PATCH', `/resource-types/${type.id}`, {
    field_defs: type.field_defs.map((def) =>
      def.key === 'team' ? { ...def, options: [{ value: 'dev', label: 'Entwicklung' }] } : def,
    ),
  });
  const year = new Date().getFullYear();
  for (const [who, joined] of [
    ['Anna Schmidt', '2020-01-01'],
    ['Konstantin Schneider', `${year}-07-01`],
  ])
    await library('POST', '/plugins/products/people', { name: who, fields: { team: 'dev', joined } });
  return org;
}

/** The parts of the box called `name` that stand beyond its edges, with how far. */
const outside = (page: Page, name: string) =>
  page.getByRole('search', { name }).evaluate((box) => {
    const edge = box.getBoundingClientRect();
    return [...box.querySelectorAll('*')].flatMap((part) => {
      const { left, right, width } = part.getBoundingClientRect();
      const by = Math.round(Math.max(right - edge.right, edge.left - left));
      return width > 1 && by > 0 ? [`${part.tagName} ${part.textContent}: ${by} px`] : [];
    });
  });

/** The fields of the box called `name` whose value is wider than the room for it. */
const cut = (page: Page, name: string) =>
  page
    .getByRole('search', { name })
    .evaluate((box) =>
      [...box.querySelectorAll('input, [role="group"], [role="combobox"]')]
        .filter((field) => field.clientWidth > 1 && field.scrollWidth > field.clientWidth + 1)
        .map((field) => `${field.getAttribute('aria-label') ?? field.id}: ${field.scrollWidth}/${field.clientWidth}`),
    );

test('Leave’s report and the search for equipment fit beside the navigation', async ({ page }, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Laptop ${info.project.name}${info.retry}`);
  await measured(page);
  await signIn(page, PEOPLE.alice, t);

  await page.goto(`/o/${org}/leave/reports`);
  const report = page.getByRole('table', { name: t('app.leave.reports.caption') });
  await expect(report.getByRole('row')).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => window.__osLook.squeezed())).toEqual([]);

  const search = t('app.equipment.find.search');
  const found: Record<string, string[]> = {};
  for (const width of [1024, 900]) {
    await page.setViewportSize({ width, height: 768 });
    await page.goto(`/o/${org}/equipment`);
    await expect(page.getByRole('search', { name: search }).getByLabel(t('app.equipment.find.amount'))).toBeVisible();
    found[width] = [...(await outside(page, search)), ...(await cut(page, search))];
  }
  expect(found).toEqual({ 900: [], 1024: [] });
  await alice.request.dispose();
});

test('a row’s buttons stand beside its name in the administration, and a workspace’s tabs take two rows', async ({
  page,
}, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Laptop rows ${info.project.name}${info.retry}`);
  const long = 'Außenstelle Nürnberg-Langwasser mit Bereitschaftsdienst am Wochenende und an Feiertagen';
  await alice.library('POST', '/calendars', { name: long, time_zone: 'Europe/Berlin' }, org);
  const { items } = await alice.library<{ items: { id: string; name: string }[] }>(
    'GET',
    '/workspaces',
    undefined,
    org,
  );
  await measured(page);
  await signIn(page, PEOPLE.alice, t);

  await page.goto(`/o/${org}/admin/advanced/calendars`);
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: long })).toBeVisible();
  const rows = await main.locator('tbody tr').evaluateAll((all) =>
    all.map((row) => {
      const box = (part: Element | null | undefined) => {
        const { top, bottom, left, right } = part?.getBoundingClientRect() ?? new DOMRect();
        return { top, bottom, left, right };
      };
      const cells = [...row.children];
      return { row: box(row), cells: cells.map(box), buttons: [...row.querySelectorAll('button, td a')].map(box) };
    }),
  );
  expect(rows.length).toBeGreaterThan(3);
  for (const { row, cells, buttons } of rows) {
    const [name, ...rest] = cells;
    const actions = rest.pop();
    if (!name || !actions) throw new Error('no cells');
    expect(Math.abs(actions.top - name.top), 'the buttons’ line is the name’s').toBeLessThan(12);
    expect(actions.left, 'they stand after it').toBeGreaterThanOrEqual(name.right);
    expect(row.right - Math.max(...buttons.map(({ right }) => right)), 'at the end of the row').toBeLessThan(24);
    for (const cell of rest) expect(cell.top, 'the rest stands under both').toBeGreaterThanOrEqual(name.bottom);
  }
  expect(await page.evaluate(() => window.__osLook.squeezed())).toEqual([]);

  await page.goto(`/o/${org}/admin/advanced/workspaces/${items[0]?.id}`);
  const tabs = page.getByRole('navigation', { name: items[0]?.name ?? '', exact: true }).getByRole('listitem');
  await expect(tabs).toHaveCount(8);
  const tops = await tabs.evaluateAll((all) => all.map((tab) => Math.round(tab.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'the rows the tabs take').toBe(2);
  await alice.request.dispose();
});

test('the notifications’ table breaks no short word on a phone', async ({ page }, info) => {
  const alice = await signedIn(PEOPLE.alice);
  const org = await organization(alice, `Phone words ${info.project.name}${info.retry}`);
  await measured(page);
  await signIn(page, PEOPLE.alice, t);
  const found: Record<string, string[]> = {};
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/o/${org}/settings/notifications`);
    await expect(page.getByRole('table').getByRole('checkbox').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    found[width] = await page.evaluate(() => window.__osLook.squeezed());
  }
  expect(found).toEqual({ 320: [], 360: [], 390: [] });
  await alice.request.dispose();
});
