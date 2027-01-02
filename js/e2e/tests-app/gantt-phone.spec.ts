/**
 * Gantt plans on a phone (M12 spec §5.1): the plan opens on its list, tasks are added, linked and changed in the
 * dialog, and the chart is to look at and scroll, without dragging.
 */
import { type Api, asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const t = textsOf('de');
const PLANS = '/plugins/products/gantt/plans';
test.use({ locale: 'de-DE', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

interface Plan {
  tasks: { id: string; name: string; start: string }[];
}

test('a plan made and changed on a phone', async ({ page }, info) => {
  test.setTimeout(120_000);
  const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
  await signIn(page, PEOPLE.alice, t);
  const alice: Api = await asPerson(page);
  const organization = await germanOrganization(alice, `Phone plan ${tag}`, 'de', 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);

  await page.goto(`/o/${organization}/gantt`);
  await page
    .getByRole('link', { name: t('app.gantt.plans.new') })
    .first()
    .tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(t('app.gantt.plans.name')).fill('Umzug');
  await dialog.getByRole('button', { name: t('app.gantt.plan.form.create') }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Umzug' })).toBeVisible();
  const plan = new URL(page.url()).searchParams.get('plan') ?? '';
  const start = async (name: string) =>
    (await alice.library<Plan>('GET', `${PLANS}/${plan}`, undefined, organization)).tasks.find(
      (task) => task.name === name,
    )?.start;

  for (const name of ['Packen', 'Fahren']) {
    await page.getByRole('link', { name: t('app.gantt.task.add') }).tap();
    await dialog.getByLabel(t('app.gantt.plans.name')).fill(name);
    await dialog.getByRole('button', { name: t('app.gantt.task.addIt'), exact: true }).tap();
    await expect(dialog).toBeHidden();
  }

  // The buttons over it share one line.
  const tops = ['chart', 'history', 'undo', 'redo'].map(async (name) => {
    const box = await page.getByRole('button', { name: t(`app.gantt.plan.${name}`), exact: true }).boundingBox();
    return Math.round(box?.y ?? 0);
  });
  const more = await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Umzug' }) }).boundingBox();
  expect(new Set([...(await Promise.all(tops)), Math.round(more?.y ?? 0)]).size).toBe(1);

  // The list is where a phone starts; the link is made in the dialog.
  await page.getByRole('button', { name: 'Fahren', exact: true }).tap();
  const earlier = dialog.getByRole('combobox', { name: t('app.gantt.dialog.add.before') });
  await earlier.tap();
  await earlier.fill('Pack');
  await page.getByRole('option', { name: 'Packen', exact: true }).tap();
  await dialog.getByRole('button', { name: t('app.save') }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => ((await start('Fahren')) ?? '') > ((await start('Packen')) ?? '')).toBe(true);
  const before = await start('Fahren');

  // A longer first task moves the one after it.
  await page.getByRole('button', { name: 'Packen', exact: true }).tap();
  await dialog.getByLabel(t('app.gantt.dialog.duration.day')).fill('3');
  await dialog.getByRole('button', { name: t('app.save') }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(() => start('Fahren')).not.toBe(before);
  await page.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true }).tap();
  await expect.poll(() => start('Fahren')).toBe(before);

  // The chart is to look at.
  await page.getByRole('button', { name: t('app.gantt.plan.chart'), exact: true }).tap();
  await expect(page.locator('os-gantt')).toHaveAttribute('read-only', 'true');
  await expect(page.locator('os-gantt .b-gantt-task-wrap').first()).toBeVisible();
  await expect(page.getByRole('link', { name: t('app.gantt.task.add') })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
