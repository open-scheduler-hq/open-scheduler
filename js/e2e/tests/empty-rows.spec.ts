/**
 * A timeline without a row says why, in the element's own words (as `<os-list>` does), never in Bryntum's "No records
 * to display": nothing while it loads, then that there are no resources, or that the reader's filter leaves none, with
 * a button that clears it. The workspace is a new one, with nothing in it.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { box, open, resourceId, showWorkspace, THIS_WEEK, treeRows, VACATION_ROWS, workspaceId } from './helpers';

const EMPTY = 'There are no resources here yet.';
const NONE = 'No resource matches the filter.';

const said = (page: Page): Locator => page.locator('os-timeline .os-empty [role="status"]');
const clear = (page: Page): Locator => page.locator('os-timeline').getByRole('button', { name: 'Clear the filter' });
const control = (page: Page, name: string): Locator => page.locator(`os-timeline [name="${name}"]`);

/** What stands where Bryntum says its own sentence: text a reader sees. */
const bryntums = (page: Page): Promise<string[]> =>
  page.locator('os-timeline .b-empty-text').evaluateAll((found) => found.map((each) => each.textContent.trim()));

/** Whether all of `inner` is inside `outer`, a pixel aside. */
async function inside(inner: Locator, outer: Locator): Promise<boolean> {
  const [a, b] = [await box(inner), await box(outer)];
  return (
    a.width > 0 &&
    a.x >= b.x - 1 &&
    a.y >= b.y - 1 &&
    a.x + a.width <= b.x + b.width + 1 &&
    a.y + a.height <= b.y + b.height + 1
  );
}

async function make<T>(page: Page, path: string, data: object): Promise<T> {
  const answer = await page.request.post(`/scheduler/v1/${path}`, { data });
  expect(answer.status(), await answer.text()).toBe(201);
  return (await answer.json()) as T;
}

test('a workspace without resources says so once it is read, in the page’s language, until it has one', async ({
  page,
}) => {
  await open(page, THIS_WEEK);
  const workspace = await make<{ id: string }>(page, 'workspaces', { name: 'Z empty', time_zone: 'Europe/Berlin' });
  try {
    // The read is held: nobody knows yet whether there is anything.
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const read = (url: URL) => url.pathname.endsWith(`/workspaces/${workspace.id}/timeline`);
    await page.route(read, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/?${THIS_WEEK}&workspace=${workspace.id}`);
    await expect(page.locator('os-timeline .b-grid-empty')).toBeAttached();
    await expect(said(page)).toHaveText('');
    expect(await bryntums(page)).toEqual(['']);
    answer();

    await expect(said(page)).toHaveText(EMPTY);
    await expect(said(page)).toBeVisible();
    expect(await inside(said(page), page.locator('os-timeline'))).toBe(true);
    await expect(clear(page)).toHaveCount(0);
    expect(await bryntums(page)).toEqual(['']);

    await page.locator('#locale').selectOption('de');
    await expect(said(page)).toHaveText('Hier gibt es noch keine Ressourcen.');
    expect(await bryntums(page)).toEqual(['']);
    await page.locator('#locale').selectOption('en');
    await expect(said(page)).toHaveText(EMPTY);

    // On the way to another workspace nothing is said of that one, and it has rows.
    const vacation = await workspaceId(page, 'Vacation');
    let second = () => {};
    const heldToo = new Promise<void>((resolve) => {
      second = resolve;
    });
    await page.route(
      (url) => url.pathname.endsWith(`/workspaces/${vacation}/timeline`),
      async (route) => {
        await heldToo;
        await route.continue();
      },
    );
    await page.locator('#workspace').selectOption({ label: 'Vacation' });
    await expect(said(page)).toHaveText('');
    second();
    await expect(treeRows(page)).toHaveText(VACATION_ROWS);
    await expect(said(page)).toHaveText('');
    await page.locator('#workspace').selectOption({ label: 'Z empty' });
    await expect(said(page)).toHaveText(EMPTY);

    // Someone adds a resource meanwhile: its row is there, and the sentence is gone.
    await make(page, `workspaces/${workspace.id}/nodes`, { resource_id: await resourceId(page, 'Alice') });
    await expect(treeRows(page)).toHaveText(['Alice']);
    await expect(said(page)).toHaveText('');
  } finally {
    expect((await page.request.delete(`/scheduler/v1/workspaces/${workspace.id}`)).ok()).toBe(true);
  }
});

test('a filter that leaves no row says so, and is cleared from there', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  await expect(said(page)).toHaveText('');
  await page.evaluate(() => {
    const heard: unknown[] = [];
    (window as unknown as { heard: unknown[] }).heard = heard;
    document.addEventListener('os-filter-change', (event) => heard.push((event as CustomEvent).detail.filter));
  });

  await control(page, 'filter').click();
  await control(page, 'filter-text').fill('nobody of this name');
  await expect(treeRows(page)).toHaveCount(0);
  await expect(said(page)).toHaveText(NONE);
  expect(await bryntums(page)).toEqual(['']);
  await expect(clear(page)).toBeVisible();

  // With the panel still open, its box is emptied too.
  await clear(page).click();
  await expect(treeRows(page)).toHaveText(VACATION_ROWS);
  await expect(said(page)).toHaveText('');
  await expect(clear(page)).toHaveCount(0);
  await expect(control(page, 'filter')).toHaveText('Filter');
  expect(await page.evaluate(() => (window as unknown as { heard: unknown[] }).heard.at(-1))).toEqual({});

  // By keyboard: the button goes with the filter, and the focus stays in the timeline.
  await page.locator('os-timeline').evaluate((timeline) => {
    (timeline as HTMLElement & { filter: unknown }).filter = { text: 'nobody of this name' };
  });
  await expect(said(page)).toHaveText(NONE);
  await clear(page).focus();
  await page.keyboard.press('Enter');
  await expect(treeRows(page)).toHaveText(VACATION_ROWS);
  expect(
    await page.locator('os-timeline').evaluate((timeline) => timeline.shadowRoot?.activeElement?.tagName ?? null),
  ).not.toBeNull();
});

test('without the element’s controls the filter is the page’s: the sentence has no button', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  const timeline = page.locator('os-timeline');
  await timeline.evaluate((element) => {
    element.setAttribute('controls', 'off');
    (element as HTMLElement & { filter: unknown }).filter = { text: 'nobody of this name' };
  });
  await expect(said(page)).toHaveText(NONE);
  await expect(clear(page)).toHaveCount(0);
  await timeline.evaluate((element) => element.removeAttribute('controls'));
  await expect(clear(page)).toBeVisible();
});

test('the page’s own choice of resources is no filter of the reader’s', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Vacation', VACATION_ROWS);
  await page.locator('os-timeline').evaluate((timeline) => timeline.setAttribute('resources', 'gone'));
  await expect(treeRows(page)).toHaveCount(0);
  await expect(said(page)).toHaveText(EMPTY);
  await expect(clear(page)).toHaveCount(0);
});

for (const width of [390, 320]) {
  test(`on a page ${width} px wide, the sentence and its button fit the element`, async ({ page }) => {
    await open(page, THIS_WEEK);
    await showWorkspace(page, 'Vacation', VACATION_ROWS);
    await page.setViewportSize({ width, height: 700 });
    await page.locator('os-timeline').evaluate((timeline) => {
      (timeline as HTMLElement & { filter: unknown }).filter = { text: 'nobody of this name' };
    });
    await expect(said(page)).toHaveText(NONE);
    await expect(clear(page)).toBeVisible();
    const timeline = page.locator('os-timeline');
    for (const part of [said(page), clear(page)]) expect(await inside(part, timeline)).toBe(true);
    await clear(page).click();
    await expect(treeRows(page)).toHaveText(VACATION_ROWS);
  });
}
