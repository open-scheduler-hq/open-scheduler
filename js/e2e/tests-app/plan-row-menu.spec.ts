/**
 * The menu of a Gantt plan's row where the plan is filtered, and what it has of the clipboard (M12 spec §5.1). On a
 * desktop, in every browser, as each lets a page copy in its own way: a group and a task are parked from the menu while
 * a filter hides some of it, which is said before and after, and taken back; "3 tasks parked" filters the plan by them;
 * the group is copied from its menu and pasted below another task. The keys of the menu, of the filter and of the chart
 * don't get in each other's way, and a heading has no menu. On a phone, in German, the same menu copies and pastes.
 */
import type { Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, said } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';

interface Plan {
  last_day: string;
  tasks: { id: string; name: string; parent_id: string | null; parked: boolean }[];
}

/** An organization of Alice's with a plan from March 1, 2027: "Build" (Dig, Pour), "Garden" (Path, Pond) and "Paint". */
async function planned(alice: Api, name: string, language: Language) {
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const library = <Answer>(method: string, path: string, body?: unknown) =>
    alice.library<Answer>(method, `${PLANS}${path}`, body, organization);
  const { id } = await library<{ id: string }>('POST', '', { name: 'Relaunch', access: 'open', start: '2027-03-01' });
  const ids = Object.fromEntries(
    ['Build', 'Dig', 'Pour', 'Garden', 'Path', 'Pond', 'Paint'].map((name) => [name, crypto.randomUUID()]),
  ) as Record<'Build' | 'Dig' | 'Pour' | 'Garden' | 'Path' | 'Pond' | 'Paint', string>;
  const add = (task: keyof typeof ids, more: object = {}) => ({ op: 'task.add', id: ids[task], name: task, ...more });
  const operations = [
    add('Build'),
    add('Dig', { parent_id: ids.Build, duration: 3 }),
    add('Pour', { parent_id: ids.Build, duration: 12 }),
    add('Garden'),
    add('Path', { parent_id: ids.Garden, duration: 2 }),
    add('Pond', { parent_id: ids.Garden, duration: 5 }),
    add('Paint', { duration: 4 }),
  ];
  await library('POST', `/${id}/changes`, { id: crypto.randomUUID(), operations });
  const read = () => library<Plan>('GET', `/${id}`);
  return {
    ids,
    address: `/o/${organization}/gantt?plan=${id}`,
    read,
    parked: async () => (await read()).tasks.filter((task) => task.parked).map((task) => task.name),
  };
}

const cell = (page: Page, id: string) =>
  page.locator(`os-gantt .b-grid-sub-grid-locked .b-grid-row[data-id="${id}"] [data-column="osg-name"]`);
/** The names in the chart's table, from the top down. */
const names = (page: Page) =>
  page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row').evaluateAll((all) =>
    all
      .filter((row) => !row.querySelector('.osg-add'))
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((row) => row.querySelector('[data-column="osg-name"]')?.textContent?.trim()),
  );
const done = (page: Page, text: string) => page.locator('main .MuiAlert-root').filter({ hasText: text });
/** An entry of a menu, by its words: the key beside it isn't among them. */
const entry = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
/** The key beside "Copy". */
const copyKey = (page: Page) => page.getByRole('menu').getByText(/^(Ctrl\+|Strg\+|⌘)C$/);

test.describe('with a mouse and a keyboard', () => {
  test.skip(({ isMobile }) => isMobile, 'a desktop has them');
  test.use({ viewport: { width: 1400, height: 900 }, locale: 'en-US' });
  const t = textsOf('en');

  test('parks what a filter partly hides, shows what is parked, copies and pastes', async ({ page }, info) => {
    test.setTimeout(150_000);
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Row menu ${info.project.name}${info.retry}`, 'en');
    await page.goto(plan.address);
    await expect(cell(page, plan.ids.Paint)).toBeVisible();

    const filter = (count: number) => page.getByRole('button', { name: count ? `Filter (${count})` : 'Filter' });
    await filter(0).click();
    await page.getByRole('searchbox', { name: 'Search in the names' }).fill('p');
    await expect.poll(() => names(page)).toEqual(['Build', 'Pour', 'Garden', 'Path', 'Pond', 'Paint']);
    await page.keyboard.press('Escape');
    await expect(filter(1)).toBeFocused();

    // "Dig" goes along with its group, and has no row.
    await cell(page, plan.ids.Build).click();
    await cell(page, plan.ids.Paint).click({ modifiers: ['ControlOrMeta'] });
    await cell(page, plan.ids.Build).click({ button: 'right' });
    await entry(page, 'Park 2 tasks').click();
    await expect(page.getByRole('menu')).toContainText(
      '2 tasks that are in them are parked too. 1 of them isn’t shown at the moment.',
    );
    expect(await plan.parked()).toEqual([]);
    await entry(page, 'Yes, park').click();
    const line = done(page, '4 tasks parked. 1 of them isn’t shown at the moment.');
    await expect(line).toBeVisible();
    expect((await plan.parked()).sort()).toEqual(['Build', 'Paint']);
    await line.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(plan.parked).toEqual([]);
    await expect(done(page, 'Undone.')).toBeVisible();
    await expect(line).toHaveCount(0);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();

    await page.getByRole('button', { name: '3 tasks parked' }).click();
    await expect.poll(() => names(page)).toEqual(['Build', 'Dig', 'Pour', 'Paint']);
    await expect(filter(1)).toBeFocused();

    // The press in the menu is what the browser asks for before a page may copy. Both are still chosen; now one is.
    await cell(page, plan.ids.Build).click();
    await cell(page, plan.ids.Build).click({ button: 'right' });
    await expect(copyKey(page)).toBeVisible();
    await entry(page, 'Copy').click();
    await expect(said(page, 'Copied 3 tasks.')).toBeVisible();
    await page.getByRole('button', { name: 'Show all tasks' }).first().click();
    await expect.poll(() => names(page)).toHaveLength(7);
    await cell(page, plan.ids.Path).click({ button: 'right' });
    await entry(page, 'Paste below…').click();
    const dialog = page.getByRole('dialog', { name: 'Paste tasks' });
    await dialog.getByRole('textbox', { name: 'Copied rows' }).focus();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(dialog.getByRole('combobox', { name: 'Where' })).toContainText('After “Path”');
    await dialog.getByRole('button', { name: 'Add 3 tasks' }).click();
    await expect(done(page, 'Added 3 tasks.').getByRole('button', { name: 'Undo' })).toBeVisible();
    await expect
      .poll(() => names(page))
      .toEqual(['Build', 'Dig', 'Pour', 'Garden', 'Path', 'Build', 'Dig', 'Pour', 'Pond', 'Paint']);
  });

  test('a menu, the filter and the chart have their keys each', async ({ page }, info) => {
    test.setTimeout(120_000);
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Row keys ${info.project.name}${info.retry}`, 'en');
    await page.goto(plan.address);
    const selected = page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row.b-selected');
    await cell(page, plan.ids.Dig).click();
    await cell(page, plan.ids.Paint).click({ modifiers: ['ControlOrMeta'] });

    // With the menu open, its keys are its own: none deletes, copies or pastes on the chart under it.
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu', { name: '2 tasks chosen' })).toBeVisible();
    for (const key of ['Delete', 'ControlOrMeta+c', 'ControlOrMeta+v']) await page.keyboard.press(key);
    await expect(page.getByRole('menu', { name: '2 tasks chosen' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(selected).toHaveCount(2); // Escape closed the menu, and no more
    await expect(cell(page, plan.ids.Paint)).toBeFocused();
    expect((await plan.read()).tasks).toHaveLength(7);

    // Copied with the key, both of them; and with the menu, by the keyboard alone.
    await page.keyboard.press('ControlOrMeta+c');
    await expect(said(page, 'Copied 2 tasks.')).toBeVisible();
    await cell(page, plan.ids.Pond).click();
    await page.keyboard.press('Shift+F10');
    await expect(entry(page, 'Edit')).toBeFocused();
    for (let n = 0; n < 3; n += 1) await page.keyboard.press('ArrowDown');
    await expect(entry(page, 'Copy')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(said(page, 'Copied “Pond”.')).toBeVisible();
    await expect(said(page, 'Copied 2 tasks.')).toHaveCount(0);
    await expect(cell(page, plan.ids.Pond)).toBeFocused();

    // A heading folds with Enter, and has neither a menu nor anything to delete or copy.
    await page.getByRole('button', { name: /^View: / }).click();
    await entry(page, 'Sorting and grouping…').click();
    const dialog = page.getByRole('dialog', { name: 'Sorting and grouping' });
    await dialog.getByRole('combobox', { name: 'Grouped by' }).click();
    await page.getByRole('option', { name: 'Status', exact: true }).click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(() => names(page)).toEqual(['To do (5)', 'Dig', 'Pour', 'Path', 'Pond', 'Paint']);
    const heading = page
      .locator('os-gantt .b-grid-sub-grid-locked .b-grid-row')
      .filter({ hasText: 'To do (5)' })
      .locator('[data-column="osg-name"]');
    await heading.click({ position: { x: 120, y: 8 } });
    for (const key of ['Shift+F10', 'Delete', 'ControlOrMeta+c']) await page.keyboard.press(key);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(said(page, 'Copied “Pond”.')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect.poll(() => names(page)).toEqual(['To do (5)']);
    await page.keyboard.press('Enter');
    await expect.poll(() => names(page)).toHaveLength(6);
    expect((await plan.read()).tasks).toHaveLength(7);
  });
});

test.describe('on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'a phone has no right button');
  test.use({ locale: 'de-DE' });
  const t = textsOf('de');

  test('copies from a row’s menu, pastes below another, and filters by what is parked', async ({ page }, info) => {
    test.setTimeout(120_000);
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Zeilen ${info.project.name}${info.retry}`, 'de');
    await page.goto(plan.address);
    const more = (name: string) =>
      page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name }), exact: true });
    await more('Garden').tap();
    await expect(entry(page, 'Gruppe duplizieren')).toBeVisible();
    await expect(copyKey(page)).toBeHidden(); // nobody has such keys there
    await entry(page, 'Kopieren').tap();
    await expect(said(page, '3 Aufgaben kopiert.')).toBeVisible();
    await more('Dig').tap();
    await entry(page, 'Darunter einfügen …').tap();
    const dialog = page.getByRole('dialog', { name: 'Aufgaben einfügen' });
    await dialog.getByRole('textbox', { name: 'Kopierte Zeilen' }).focus();
    await page.keyboard.press('ControlOrMeta+v');
    await dialog.getByRole('button', { name: '3 Aufgaben hinzufügen' }).tap();
    await expect(done(page, '3 Aufgaben hinzugefügt.')).toBeVisible();
    await expect.poll(async () => (await plan.read()).tasks.length).toBe(10);

    await more('Paint').tap();
    await entry(page, 'Zurückstellen').tap();
    await page.getByRole('button', { name: '1 Aufgabe zurückgestellt' }).tap();
    await expect(page.getByRole('button', { name: 'Filter (1)' })).toBeFocused();
    await expect(page.locator('main tr[data-row]')).toHaveCount(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
  });
});
