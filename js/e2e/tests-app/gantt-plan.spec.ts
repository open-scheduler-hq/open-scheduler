/**
 * A planner's whole way through a Gantt plan (M12 spec §5): a plan is made, three tasks are added and linked, one is
 * dragged on the chart and the next moves with it, that is taken back and made again, a task is changed in its dialog,
 * a second person's change arrives by itself, and as a viewer they can't change anything.
 */
import type { Page } from '@playwright/test';
import { type Api, asPerson, every, invite, PEOPLE, personFor } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, giveRole, pageOf, productWorkspace } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('en');
const OPTIONS = { locale: 'en-US', viewport: { width: 1400, height: 800 }, hasTouch: false, isMobile: false };
const PLANS = '/plugins/products/gantt/plans';

// A mouse and a wide window: on a phone the chart is only to look at.
test.use(OPTIONS);

interface Task {
  id: string;
  name: string;
  version: number;
  start: string;
}

const tasksOf = async (api: Api, organization: string, plan: string) =>
  (await api.library<{ tasks: Task[] }>('GET', `${PLANS}/${plan}`, undefined, organization)).tasks;

const bar = (page: Page, id: string) => page.locator(`os-gantt .b-gantt-task-wrap[data-task-id="${id}"]`).first();

async function box(page: Page, id: string) {
  const found = await bar(page, id).boundingBox();
  if (!found) throw new Error(`no bar ${id}`);
  return found;
}

test('a planner’s whole way', async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  await signIn(page, PEOPLE.alice, t);
  const alice = await asPerson(page);
  const organization = await germanOrganization(alice, `Studio ${tag}`, 'en', 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const bob = personFor('bob', info.retry);
  const bobId = await invite(alice, organization, bob);
  const workspace = await productWorkspace(alice, organization, 'products.gantt');
  await giveRole(alice, organization, 'products.gantt', 'planner', bobId, workspace);
  // Only somebody in People can be listed in a plan.
  const people = '/plugins/products/people';
  const person = await alice.library<{ id: string }>('POST', people, { name: 'Bob', fields: {} }, organization);
  await alice.library('POST', `${people}/${person.id}/link`, { user_id: bobId }, organization);

  // A new plan, by its dialog.
  await page.goto(`/o/${organization}/gantt`);
  await page
    .getByRole('link', { name: t('app.gantt.plans.new') })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('app.gantt.plans.name')).fill('Relaunch');
  await dialog.getByRole('button', { name: t('app.gantt.plan.form.create') }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Relaunch' })).toBeVisible();

  for (const name of ['Design', 'Build', 'Launch']) {
    await page.getByRole('link', { name: t('app.gantt.task.add') }).click();
    await dialog.getByLabel(t('app.gantt.plans.name')).fill(name);
    await dialog.getByRole('button', { name: t('app.gantt.task.addIt'), exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  const plan = new URL(page.url()).searchParams.get('plan') ?? '';
  const made = await tasksOf(alice, organization, plan);
  const id = (name: string) => made.find((task) => task.name === name)?.id ?? '';
  const start = async (name: string) =>
    (await tasksOf(alice, organization, plan)).find((task) => task.id === id(name))?.start;

  // Linked from the list, in each task's dialog.
  await page.getByRole('button', { name: t('app.gantt.plan.list'), exact: true }).click();
  for (const [task, before] of [
    ['Build', 'Design'],
    ['Launch', 'Build'],
  ] as const) {
    await page.getByRole('button', { name: task, exact: true }).click();
    await dialog.getByRole('combobox', { name: t('app.gantt.dialog.add.before') }).click();
    await page.getByRole('option', { name: before }).click();
    await dialog.getByRole('button', { name: t('app.save') }).click();
    await expect(dialog).toBeHidden();
  }
  await page.getByRole('button', { name: t('app.gantt.plan.chart'), exact: true }).click();

  // The chart fills its card in any window, and no column's name is cut.
  const chart = page.locator('os-gantt');
  for (const height of [572, 1000, 800]) {
    await page.setViewportSize({ width: 1400, height });
    await expect
      .poll(() => chart.evaluate((el) => el.getBoundingClientRect().height - (el.parentElement?.clientHeight ?? 0)))
      .toBe(0);
  }
  const cut = () =>
    chart.evaluate((el) =>
      [...(el.shadowRoot ?? el).querySelectorAll<HTMLElement>('.b-grid-header-text-content')]
        .filter((head) => head.scrollWidth > head.clientWidth)
        .map((head) => head.textContent),
    );
  expect(await cut()).toEqual([]);

  // "Design" is dragged three days on, and what follows it moves with it.
  await expect(bar(page, id('Launch'))).toBeVisible();
  const before = { design: await start('Design'), launch: await start('Launch') };
  await expect(async () => {
    expect((await box(page, id('Build'))).x).toBeGreaterThan((await box(page, id('Design'))).x);
  }).toPass();
  const from = await box(page, id('Design'));
  const launchAt = (await box(page, id('Launch'))).x;
  const day = from.width;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + day * 3, from.y + from.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => start('Design')).not.toBe(before.design);
  await expect.poll(() => start('Launch')).not.toBe(before.launch);
  await expect.poll(async () => (await box(page, id('Launch'))).x).toBeGreaterThan(launchAt + day);
  const moved = { design: await start('Design'), launch: await start('Launch') };

  await page.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true }).click();
  await expect.poll(() => start('Launch')).toBe(before.launch);
  await expect.poll(async () => Math.abs((await box(page, id('Launch'))).x - launchAt)).toBeLessThan(2);
  await page.getByRole('button', { name: t('app.gantt.plan.redo'), exact: true }).click();
  await expect.poll(() => start('Launch')).toBe(moved.launch);
  expect(await start('Design')).toBe(moved.design);

  // The dialog, opened from the chart.
  await bar(page, id('Launch')).dblclick();
  await dialog.getByLabel(t('app.gantt.plans.name')).fill('Go live');
  await dialog.getByRole('button', { name: t('app.save') }).click();
  await expect(dialog).toBeHidden();
  const names = page.locator('os-gantt .b-grid-sub-grid-locked');
  await expect(names).toContainText('Go live');

  // Bob's change comes by itself.
  await alice.library('PUT', `${PLANS}/${plan}/members/${bobId}`, { role: 'editor' }, organization);
  const theirs = await pageOf(browser, OPTIONS, bob, t);
  const bobApi = await asPerson(theirs);
  const design = (await tasksOf(alice, organization, plan)).find((task) => task.id === id('Design'));
  await bobApi.library(
    'POST',
    `${PLANS}/${plan}/changes`,
    {
      id: crypto.randomUUID(),
      operations: [{ op: 'task.change', id: design?.id, version: design?.version, name: 'Concept' }],
    },
    organization,
  );
  await expect(names).toContainText('Concept');

  // As a viewer they see it all, and can change nothing.
  await alice.library('PUT', `${PLANS}/${plan}/members/${bobId}`, { role: 'viewer' }, organization);
  await theirs.goto(`/o/${organization}/gantt?plan=${plan}`);
  await expect(theirs.locator('os-gantt')).toHaveAttribute('read-only', 'true');
  await expect(theirs.getByRole('link', { name: t('app.gantt.task.add') })).toHaveCount(0);
  await expect(theirs.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true })).toHaveCount(0);
  const was = await start('Design');
  const at = await box(theirs, id('Design'));
  await theirs.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await theirs.mouse.down();
  await theirs.mouse.move(at.x + at.width / 2 + day * 3, at.y + at.height / 2, { steps: 8 });
  await theirs.mouse.up();
  await theirs.getByRole('button', { name: t('app.gantt.plan.list'), exact: true }).click();
  await theirs.getByRole('button', { name: 'Go live', exact: true }).click();
  const theirDialog = theirs.getByRole('dialog');
  await expect(theirDialog.getByLabel(t('app.gantt.plans.name'))).toBeDisabled();
  await expect(theirDialog.getByRole('button', { name: t('app.save') })).toHaveCount(0);
  expect((await tasksOf(alice, organization, plan)).find((task) => task.id === id('Design'))?.start).toBe(was);
  expect(await every<{ id: string }>(alice, `${PLANS}?limit=10`, organization)).toHaveLength(1);
  await theirs.context().close();
});
