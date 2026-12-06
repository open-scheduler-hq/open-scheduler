/**
 * Plugins in the demo host's UI (M4 spec §9.3, §10; done-when 7 and 8). The demo plugin's rule texts come from
 * `GET /v1/plugins`, with or without a UI plugin. The demo's UI plugin (`src/demo_host/ui.js`, served as the demo
 * plugin's UI module) shows the ticket on Allocation bars and adds "Comments…" to the booking menu; `?ui-plugins=off`
 * opens the page without it. The other tests register contributions from the page, into the registry the bundle
 * exports.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bar,
  booking,
  bookingFrom,
  box,
  center,
  DAY,
  drag,
  nextWrite,
  open,
  PROJECTS_ROWS,
  rowId,
  showWorkspace,
  THIS_WEEK,
  toast,
} from './helpers';

const WITHOUT_UI = 'ui-plugins=off';
/** The toolbar's buttons that ship with the elements, shown since the demo host has the csv and ics plugins. */
const BUILT_IN = ['Export CSV', 'Subscribe'];
/** Bob's On-call shift: Saturday 2026-12-19 into Monday, Berlin time. */
const BOBS_SHIFT = '2026-12-18T23:00:00Z';

function menuItem(page: Page, name: string): Locator {
  return page.locator('os-timeline .b-menu').getByRole('menuitem', { name, exact: true });
}

function dialog(page: Page): Locator {
  return page.locator('os-timeline dialog.os-dialog');
}

/** The bundle the page loads, which exports the registry `<os-timeline>` reads. */
const BUNDLE = '/elements/os-elements.js';

/** Drags Bob's shift a day earlier, onto a Friday: the rule refuses it, and the bar snaps back. */
async function moveBobsShift(page: Page, message: string): Promise<void> {
  const target = await bar(page, await bookingFrom(page, 'On-call', BOBS_SHIFT), 'Bob');
  const before = await center(target);
  const refused = nextWrite(page, 'PATCH');
  await drag(page, before, { x: before.x - DAY, y: before.y });
  expect((await refused).status()).toBe(422);
  await expect(toast(page)).toHaveText(message);
  await expect.poll(async () => Math.round((await center(target)).x - before.x)).toBe(0);
  await page.locator('os-timeline .os-toast-close').click();
}

test('a shift moved off the weekend snaps back with the plugin rule’s text, in English and then German', async ({
  page,
}) => {
  await open(page, THIS_WEEK, 'Bob');
  await showWorkspace(page, 'On-call', ['Alice', 'Bob']);
  await moveBobsShift(page, 'On-call shifts only on Saturday and Sunday');
  await page.locator('#locale').selectOption('de');
  await expect(page.locator('#who')).toHaveText('Angemeldet als Bob');
  await moveBobsShift(page, 'Bereitschaft nur am Samstag und Sonntag');
});

test('the rule’s text comes from the server, so it shows without the UI plugin too', async ({ page }) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`, 'Bob');
  await showWorkspace(page, 'On-call', ['Alice', 'Bob']);
  await moveBobsShift(page, 'On-call shifts only on Saturday and Sunday');
});

test('Allocation bars show their tickets under the name, and in their tooltips', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  // The bars at their full height: the demo shows Projects' utilization strip, which takes 8 px of them (§14).
  await page.locator('os-timeline [name="utilization"]').click();
  await expect(page.locator('os-timeline .os-utilization')).toHaveCount(0);
  const tickets = [
    ['Project Apollo', 'Alice', 'APO-7'],
    ['Project Zephyr', 'Alice', 'ZEP-3'],
    ['Project Apollo', 'Bob', 'APO-7'],
    ['Website redesign', 'Chris', 'WEB-42'],
  ];
  for (const [description, resource, ticket] of tickets) {
    const allocation = await booking(page, 'Projects', description ?? '', await rowId(page, resource ?? ''));
    const target = await bar(page, allocation, resource ?? '');
    await expect(target).toContainText('Allocation'); // a bar shows its type's name
    await expect(target.locator('.os-bar-extra')).toHaveText(ticket ?? '');
    // The second line sits under the name, at the bar's start, inside the bar.
    const [shape, extra] = [await box(target.locator('.b-sch-event')), await box(target.locator('.os-bar-extra'))];
    expect(extra.x - shape.x).toBeLessThan(20);
    expect(extra.y).toBeGreaterThan(shape.y + 4);
    expect(extra.y + extra.height).toBeLessThanOrEqual(shape.y + shape.height + 1);
  }
  const chris = await bar(page, await booking(page, 'Projects', 'Website redesign'), 'Chris');
  await chris.hover();
  const tip = page.locator('os-timeline .b-sch-event-tooltip');
  await expect(tip.locator('.os-tip-label')).toHaveText('Ticket');
  await expect(tip).toContainText('WEB-42');
});

test('“Comments…” in the booking menu lists a booking’s comments, as text, and adds one', async ({ page }) => {
  await open(page, THIS_WEEK);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, await booking(page, 'Projects', 'Project Zephyr'), 'Alice');
  await target.click({ button: 'right' });
  await menuItem(page, 'Comments…').click();
  await expect(dialog(page).getByRole('heading')).toHaveText('Comments');
  await expect(dialog(page)).toContainText('No comments yet.');
  // The element styles the fields a plugin puts in a dialog: the box is as wide as the dialog's body.
  const newComment = dialog(page).getByRole('textbox', { name: 'New comment' });
  const [body, field] = [await box(dialog(page).locator('.os-dialog-body')), await box(newComment)];
  expect(field.width).toBeGreaterThan(body.width * 0.9);
  await newComment.fill('Kick-off on <b>Wednesday</b>');
  const added = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/comments'),
  );
  await dialog(page).getByRole('button', { name: 'Add' }).click();
  expect((await added).status()).toBe(201);
  await expect(dialog(page)).toHaveCount(0);
  await expect(toast(page)).toHaveText('Comment added.');

  await target.click({ button: 'right' });
  await menuItem(page, 'Comments…').click();
  await expect(dialog(page).locator('li')).toHaveCount(1);
  await expect(dialog(page).locator('li')).toContainText('Kick-off on <b>Wednesday</b>');
  await expect(dialog(page).locator('li')).toContainText('alice');
  await expect(dialog(page).locator('li b')).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toHaveCount(0);

  await page.locator('#locale').selectOption('de');
  await target.click({ button: 'right' });
  await expect(menuItem(page, 'Kommentare…')).toBeVisible();
});

test('a viewer reads the comments, and adding one is refused with the server’s reason', async ({ page }) => {
  await open(page, THIS_WEEK, 'Chris');
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, await booking(page, 'Projects', 'Website redesign'), 'Chris');
  await target.click({ button: 'right' });
  await menuItem(page, 'Comments…').click(); // the only item: a viewer may change nothing
  await expect(dialog(page)).toContainText('No comments yet.');
  await dialog(page).getByRole('textbox', { name: 'New comment' }).fill('May I join?');
  const refused = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/comments'),
  );
  await dialog(page).getByRole('button', { name: 'Add' }).click();
  expect((await refused).status()).toBe(403);
  await expect(toast(page)).toHaveText('You don’t have permission to do that.');
});

test('without the UI plugin the timeline looks as before: no ticket line, no “Comments…”, built-in buttons only', async ({
  page,
}) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  await showWorkspace(page, 'Projects', PROJECTS_ROWS);
  const target = await bar(page, await booking(page, 'Projects', 'Project Apollo'), 'Alice');
  await expect(target).toContainText('Allocation');
  await expect(page.locator('os-timeline .os-bar-extra')).toHaveCount(0);
  await expect(page.locator('os-timeline .os-toolbar-actions').getByRole('button')).toHaveText(BUILT_IN);
  await target.click({ button: 'right' });
  await expect(page.locator('os-timeline .b-menu')).toBeVisible();
  await expect(menuItem(page, 'Comments…')).toHaveCount(0);
});

test('a toolbar action a page registers is a button that runs it, after the built-ins; removed, it goes', async ({
  page,
}) => {
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  const toolbar = page.locator('os-timeline .os-toolbar-actions'); // the plugins' part
  await expect(toolbar.getByRole('button')).toHaveText(BUILT_IN);
  await page.evaluate(async (bundle) => {
    const { defaultRegistry: registry } = await import(bundle);
    registry.add('messages', { id: 'test.en', plugin: 'test', locale: 'en', entries: { 'test.hello': 'Say hello' } });
    const remove = registry.add('toolbarActions', {
      id: 'hello',
      plugin: 'test',
      label: 'test.hello',
      run: (ctx: { workspace: { name: string }; actions: string[]; toast: (text: string) => void }) =>
        ctx.toast(`Hello from ${ctx.workspace.name}; may book: ${ctx.actions.includes('book')}`),
    });
    (window as unknown as { removeHello: () => void }).removeHello = remove;
  }, BUNDLE);
  const button = toolbar.getByRole('button', { name: 'Say hello' });
  await expect(toolbar.getByRole('button')).toHaveText([...BUILT_IN, 'Say hello']);
  await expect(page.locator('os-timeline .os-toolbar')).toHaveAttribute('aria-label', 'Actions');
  // The timeline makes room for the toolbar: both stay inside the element.
  const [element, timeline] = [await box(page.locator('os-timeline')), await box(page.locator('os-timeline .os-root'))];
  expect(timeline.y).toBeGreaterThanOrEqual((await box(toolbar)).y + (await box(toolbar)).height - 1);
  expect(timeline.y + timeline.height).toBeLessThanOrEqual(element.y + element.height + 1);
  await button.click();
  await expect(toast(page)).toHaveText('Hello from Lab equipment; may book: true');
  await page.evaluate(() => (window as unknown as { removeHello: () => void }).removeHello());
  await expect(toolbar.getByRole('button')).toHaveText(BUILT_IN);
});

test('plugins’ texts show as text, and a contribution that throws is skipped and logged once', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await open(page, `${THIS_WEEK}&${WITHOUT_UI}`);
  await page.evaluate(async (bundle) => {
    const { defaultRegistry: registry } = await import(bundle);
    const broken = (): never => {
      throw new Error('a broken bar text');
    };
    registry.add('barText', { id: 'broken', plugin: 'test', render: broken });
    registry.add('barText', { id: 'markup', plugin: 'test', render: () => '<img src=x onerror="window.pwned = 1">' });
    const entries = { 'test.markup': '<b>Bold</b> & more' };
    registry.add('messages', { id: 'test.en', plugin: 'test', locale: 'en', entries });
    registry.add('bookingActions', { id: 'markup', plugin: 'test', label: 'test.markup', run: () => undefined });
  }, BUNDLE);
  const imaging = await bar(page, await booking(page, 'Lab equipment', 'Cell imaging'), 'Microscope 1');
  await expect(imaging.locator('.os-bar-extra')).toHaveText('<img src=x onerror="window.pwned = 1">');
  await expect(page.locator('os-timeline .os-bar-extra img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  await imaging.click({ button: 'right' });
  await expect(menuItem(page, '<b>Bold</b> & more')).toBeVisible();
  expect(errors.filter((text) => text.includes('broken'))).toHaveLength(1);
});
