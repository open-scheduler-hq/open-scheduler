/**
 * Two people in one Gantt plan (M12 spec §4.7): what a cell was opened with is what its change is sent against, so
 * nobody's change is gone over unseen; and a change that waits for the server is saved in the name of the one who made
 * it, in the organization they made it in, or not at all.
 */
import type { Page, TestInfo } from '@playwright/test';
import { asPerson, invite, PEOPLE, personFor } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf } from './products';
import { personMenu, signIn } from './session';
import { textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';
const t = textsOf('en');

test.use({ viewport: { width: 1500, height: 900 }, hasTouch: false, isMobile: false, locale: 'en-US' });

interface Task {
  id: string;
  version: number;
  name: string;
  start: string;
  progress: number;
}

/** An organization of Alice's with a plan of three tasks, and what somebody else does in it. */
async function setUp(page: Page, info: TestInfo, label: string) {
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const name = `${label} ${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  const organization = await germanOrganization(alice, name, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const plan = (await alice.library<{ id: string }>('POST', PLANS, { name: 'House' }, organization)).id;
  const ids = { Dig: crypto.randomUUID(), Pour: crypto.randomUUID(), Roof: crypto.randomUUID() };
  const change = (operations: unknown[]) =>
    alice.library(
      'POST',
      `${PLANS}/${plan}/changes`,
      { id: crypto.randomUUID(), operations, dry_run: false },
      organization,
    );
  await change(Object.entries(ids).map(([name, id]) => ({ op: 'task.add', id, name, duration: 2 })));
  const one = async (id: string): Promise<Task> => {
    const { tasks } = await alice.library<{ tasks: Task[] }>('GET', `${PLANS}/${plan}`, undefined, organization);
    const found = tasks.find((task) => task.id === id);
    if (!found) throw new Error('no such task');
    return found;
  };
  return { alice, organization, plan, ids, change, one };
}

const cell = (page: Page, id: string, key: string) =>
  page.locator(`os-gantt .b-grid-sub-grid-locked .b-grid-row[data-id="${id}"] [data-column="osg-${key}"]`);
const editor = (page: Page) => page.locator('os-gantt .b-cell-editor:not(.b-hidden) input');

test('an open cell never goes over a change that came meanwhile, and the next one by Tab may', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const { organization, plan, ids, change, one } = await setUp(page, info, 'Cells');
  await page.goto(`/o/${organization}/gantt?plan=${plan}`);
  const refused = (name: string) => page.getByText(new RegExp(`changed “${name}” in the meantime`)).first();

  // The start of Roof is open; it is moved by somebody else, whose day the page draws.
  await cell(page, ids.Roof, 'start').dblclick();
  await expect(editor(page)).toBeVisible();
  const { version, start } = await one(ids.Roof);
  const theirs = new Date(Date.parse(start) + 3 * 86_400_000).toISOString().slice(0, 10);
  const drawn = page.locator(`os-gantt .b-gantt-task-wrap[data-task-id="${ids.Roof}"]`).first();
  const before = (await drawn.boundingBox())?.x ?? 0;
  await change([{ op: 'task.place', id: ids.Roof, version, start: theirs }]);
  await expect.poll(async () => ((await drawn.boundingBox())?.x ?? 0) > before + 5).toBe(true);
  // A day from its calendar is refused.
  await page.locator('os-gantt .b-cell-editor:not(.b-hidden) [data-ref="expand"]').click();
  await page.getByRole('gridcell', { name: /25th/ }).first().click();
  await page.keyboard.press('Enter');
  await expect(refused('Roof')).toBeVisible();
  expect((await one(ids.Roof)).start).toBe(theirs);
  await page.keyboard.press('Escape');

  // From cell to cell by Tab, each shows the task as it is by then: what is typed there counts.
  await cell(page, ids.Pour, 'name').dblclick();
  await expect(editor(page)).toHaveValue('Pour');
  await change([{ op: 'task.change', id: ids.Pour, version: (await one(ids.Pour)).version, progress: 20 }]);
  await expect(cell(page, ids.Pour, 'progress')).toHaveText(/20/);
  for (let n = 0; n < 5 && (await editor(page).first().inputValue()) !== '20'; n += 1) {
    await page.keyboard.press('Tab');
    await expect(editor(page).first()).toBeFocused();
  }
  await editor(page).first().fill('75');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await one(ids.Pour)).progress).toBe(75);
  await page.keyboard.press('Escape');

  // A click elsewhere closes a cell, and doesn't make what was typed in it newer than it is.
  await cell(page, ids.Dig, 'name').dblclick();
  await editor(page).fill('Mine');
  await change([{ op: 'task.change', id: ids.Dig, version: (await one(ids.Dig)).version, name: 'Theirs' }]);
  await expect(page.locator('os-gantt').getByText('Theirs').first()).toBeVisible();
  await cell(page, ids.Roof, 'number').click();
  await expect(refused('Theirs')).toBeVisible();
  expect((await one(ids.Dig)).name).toBe('Theirs');
});

test('what is typed in a row that a filter or a deletion takes away isn’t lost without a word', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const { organization, plan, ids, change, one } = await setUp(page, info, 'Rows');
  await page.goto(`/o/${organization}/gantt?plan=${plan}`);
  const filter = page.getByRole('button', { name: new RegExp(`^${t('app.gantt.filter.title')}`) });
  const looking = async (words: string) => {
    await filter.click();
    const panel = page.getByRole('dialog', { name: t('app.gantt.filter.title') });
    await panel.getByRole('searchbox').fill(words);
    await expect(filter).toHaveAccessibleName(new RegExp(`${words ? '\\(1\\)' : 'Filter'}$`));
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  };
  /** Types `words` into the name of a task, as far as that goes before somebody else's change is there. */
  const typing = async (id: string, words: string) => {
    await cell(page, id, 'name').dblclick();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(words);
  };
  const names = page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row [data-column="osg-name"]');
  await expect(names.filter({ hasText: 'Dig' })).toBeVisible();

  /** What the page says of it stays until it's closed, or for some seconds. */
  const refused = async (name: string) => {
    const said = page.locator('os-gantt .os-toast').filter({ hasText: `changed “${name}” in the meantime` });
    await expect(said).toBeVisible();
    await said.getByRole('button').click();
    await expect(said).toHaveCount(0);
  };

  // Pour and Roof have an "o"; then Pour gets another name from somebody else, and Roof is still there.
  await looking('o');
  await expect(names).toHaveText([/Pour/, /Roof/]);
  await typing(ids.Pour, 'Pour more');
  await change([{ op: 'task.change', id: ids.Pour, version: (await one(ids.Pour)).version, name: 'Cast' }]);
  await expect(cell(page, ids.Pour, 'name')).toHaveCount(0);
  await page.keyboard.type(' still'); // goes nowhere, and not into Roof
  await refused('Cast');
  await expect(editor(page)).toHaveCount(0);
  await expect(names).toHaveText([/Roof/]);

  // The same for the last row that the filter found.
  await looking('i');
  await expect(names).toHaveText([/Dig/]);
  await typing(ids.Dig, 'Dig deeper');
  await change([{ op: 'task.change', id: ids.Dig, version: (await one(ids.Dig)).version, name: 'Scoop' }]);
  await expect(page.getByText(t('app.gantt.view.nothing'))).toBeVisible();
  await refused('Scoop');

  // What its column doesn't take can't even be refused: the chart says so itself, though it is hidden by then.
  await looking('cast');
  await expect(names).toHaveText([/Cast/]);
  await cell(page, ids.Pour, 'duration').dblclick();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('soon');
  await change([{ op: 'task.change', id: ids.Pour, version: (await one(ids.Pour)).version, name: 'Fill' }]);
  await expect(page.getByText(t('app.gantt.view.nothing'))).toBeVisible();
  const lost = page.locator('os-gantt .os-toast').filter({ hasText: '“soon” doesn’t fit in “Duration”' });
  await expect(lost).toHaveCount(1);
  await expect(lost).toBeVisible();
  await lost.getByRole('button').click();
  await expect(lost).toHaveCount(0);

  // And for a task that was deleted.
  await looking('');
  await expect(names.filter({ hasText: 'Roof' })).toBeVisible();
  await typing(ids.Roof, 'Roof of slate');
  await change([{ op: 'task.delete', id: ids.Roof, version: (await one(ids.Roof)).version }]);
  await expect(cell(page, ids.Roof, 'name')).toHaveCount(0);
  await page.keyboard.type(' or tiles');
  await expect(page.locator('os-gantt .os-toast-text')).toHaveText(/isn’t in the plan any more: someone deleted it/);
  await expect(names.filter({ hasText: /tiles|slate|still|deeper/ })).toHaveCount(0);
  expect([(await one(ids.Dig)).name, (await one(ids.Pour)).name]).toEqual(['Scoop', 'Fill']);
});

test('what is typed as its column or the chart goes is saved, or the page says what is lost', async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const { alice, organization, plan, ids, one } = await setUp(page, info, 'Columns');
  const library = <Answer>(method: string, path: string, body: unknown) =>
    alice.library<Answer>(method, `${PLANS}${path}`, body, organization);
  const cost = { key: 'cost', label: 'Cost', type: 'number' };
  const fields = (given: object[]) => library('PATCH', `/${plan}/settings`, { fields: given });
  await fields([cost]);
  const settings = (...keys: string[]) => ({
    columns: keys.map((key) => ({ key })),
    filter: { text: '', match: 'all', conditions: [] },
    sort: [],
    groupBy: null,
    colorBy: 'status',
    zoom: 'week',
    critical: false,
  });
  const all = settings('name', 'duration', 'field:cost');
  const view = (await library<{ id: string }>('POST', `/${plan}/views`, { name: 'Team', shared: true, settings: all }))
    .id;
  const columns = (given: object) =>
    alice.library('PATCH', `/plugins/products/gantt/views/${view}`, { settings: given }, organization);
  const costOf = async (id: string) => ((await one(id)) as Task & { fields: { cost?: number } }).fields.cost;

  await page.goto(`/o/${organization}/gantt?plan=${plan}`);
  await page.getByRole('button', { name: new RegExp(`^${t('app.gantt.view.named', { name: '' })}`) }).click();
  await page.getByRole('menuitemradio', { name: /^Team/ }).click();
  await expect(cell(page, ids.Dig, 'field:cost')).toBeVisible();
  const typing = async (id: string, key: string, words: string) => {
    await cell(page, id, key).dblclick();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(words);
  };
  const said = async (words: string | RegExp) => {
    const toast = page.locator('os-gantt .os-toast').filter({ hasText: words });
    await expect(toast).toBeVisible();
    await toast.getByRole('button').click();
    await expect(toast).toHaveCount(0);
  };

  // Somebody saves the shared view with another column: the cell stays, and what was typed is in it.
  await typing(ids.Dig, 'name', 'Dig deep');
  await columns(settings('name', 'start', 'duration', 'field:cost'));
  await expect(cell(page, ids.Dig, 'start')).toBeVisible();
  await expect(cell(page, ids.Dig, 'name')).toHaveText('Dig deep');
  await expect.poll(async () => (await one(ids.Dig)).name).toBe('Dig deep');
  await expect(editor(page)).toHaveCount(0);

  // And without the very column: it's saved all the same, and said.
  await typing(ids.Dig, 'field:cost', '1200');
  await columns(settings('name', 'duration'));
  await expect(cell(page, ids.Dig, 'field:cost')).toHaveCount(0);
  await said('Dig deep: Cost changed');
  expect(await costOf(ids.Dig)).toBe(1200);

  // The field itself is deleted in the plan's settings.
  await columns(all);
  await typing(ids.Pour, 'field:cost', '88');
  await fields([]);
  await said('“Cost” is no longer shown, and “88” wasn’t saved.');
  await expect(cell(page, ids.Pour, 'field:cost')).toHaveCount(0);

  // The window gets narrow, and the page shows its list.
  await typing(ids.Pour, 'name', 'Pour twice');
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(page.locator('tr[data-row]').filter({ hasText: 'Pour twice' })).toBeVisible();
  expect((await one(ids.Pour)).name).toBe('Pour twice');
  await page.setViewportSize({ width: 1500, height: 900 });
  await expect(cell(page, ids.Pour, 'name')).toHaveText('Pour twice');
  await typing(ids.Pour, 'duration', 'half a day');
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(page.getByText('“half a day” doesn’t fit in “Duration”, and wasn’t saved.')).toBeVisible();
  await page.setViewportSize({ width: 1500, height: 900 });

  // The plan is archived: nothing can be saved any more.
  await typing(ids.Roof, 'name', 'Roof of slate');
  await library('PATCH', `/${plan}`, { archived: true });
  await expect(editor(page)).toHaveCount(0);
  await expect(page.locator('os-gantt .os-toast')).toHaveText(/archived|can’t be changed any more/);
  await expect(cell(page, ids.Roof, 'name')).toHaveText('Roof');
  expect((await one(ids.Roof)).name).toBe('Roof');
});

/** Renames Dig while the server can't be reached: the change is kept. `back`: it can be again. */
async function waiting(page: Page, organization: string, plan: string) {
  let down = true;
  let tries = 0;
  await page.route(`**/plans/${plan}/changes`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    tries += 1;
    return down ? route.fulfill({ status: 503, contentType: 'text/plain', body: 'starting' }) : route.continue();
  });
  await page.goto(`/o/${organization}/gantt?plan=${plan}&view=list`);
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Dig', exact: true }).click();
  await dialog.getByLabel(t('app.gantt.plans.name')).fill('Excavate');
  await dialog.getByRole('button', { name: t('app.save') }).click();
  await expect.poll(() => tries).toBeGreaterThan(0);
  await expect(dialog.getByText(t('app.gantt.dialog.later'))).toBeVisible({ timeout: 30_000 });
  await dialog
    .getByRole('button', { name: t('app.close'), exact: true })
    .last()
    .click();
  await expect(dialog).toBeHidden();
  return {
    tries: () => tries,
    back: () => {
      down = false;
    },
  };
}

/** Until the next try would have come: the longest wait between two is 30 seconds. */
const A_TRY = 40_000;

test('a change that waits isn’t saved in the name of whoever signs in next', async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  const { alice, organization, plan, ids } = await setUp(page, info, 'Names');
  const bob = personFor('bob', info.retry);
  const bobId = await invite(alice, organization, bob);
  // An editor is somebody from People who has an account.
  const people = '/plugins/products/people';
  const person = await alice.library<{ id: string }>('POST', people, { name: 'Bob', fields: {} }, organization);
  await alice.library('POST', `${people}/${person.id}/link`, { user_id: bobId }, organization);
  await alice.library('PUT', `${PLANS}/${plan}/members/${bobId}`, { role: 'editor' }, organization);
  const change = await waiting(page, organization, plan);
  const menu = await personMenu(page, 'Alice');
  await menu.getByRole('menuitem', { name: t('app.shell.signOut') }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  const tries = change.tries();
  change.back();
  // Into the page as it stands, without a reload.
  await page.getByLabel(t('app.signIn.email')).fill(bob.email);
  await page.getByLabel(t('app.signIn.password'), { exact: true }).fill(bob.password);
  await page.getByRole('button', { name: t('app.signIn.submit'), exact: true }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
  await page.waitForTimeout(A_TRY);
  expect(change.tries()).toBe(tries);
  // Alice's session of before has ended.
  const again = await pageOf(browser, { locale: 'en-US' }, PEOPLE.alice, t);
  const watcher = await asPerson(again);
  const found = await watcher.library<{ tasks: Task[] }>('GET', `${PLANS}/${plan}`, undefined, organization);
  expect(found.tasks.find((task) => task.id === ids.Dig)?.name).toBe('Dig');
  await again.context().close();
});

test('a change that waits is saved where it was made, also from another organization', async ({ page }, info) => {
  test.setTimeout(150_000);
  const { alice, organization, plan, ids, one } = await setUp(page, info, 'Here');
  const elsewhere = `There ${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  await germanOrganization(alice, elsewhere, 'en', 'Europe/Berlin');
  await page.reload();
  const change = await waiting(page, organization, plan);
  await page.getByRole('button', { name: /Switch organization/ }).click();
  await page.getByRole('menuitem', { name: elsewhere }).click();
  await expect(page).not.toHaveURL(new RegExp(organization));
  change.back();
  await expect.poll(async () => (await one(ids.Dig)).name, { timeout: A_TRY }).toBe('Excavate');
});
