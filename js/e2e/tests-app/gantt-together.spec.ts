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
