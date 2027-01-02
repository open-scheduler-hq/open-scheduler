/**
 * A Gantt plan's page is laid out as Leave's Team calendar: a line with the title and the main button, and under it, in
 * the plan's frame, one line with all the other buttons, in the same look at the same place.
 */
import type { Locator } from '@playwright/test';
import { asPerson, PEOPLE } from './api';
import { expect, test } from './fixtures';
import { germanOrganization } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

/** Its look, and where in the plan's frame it is. */
const look = (button: Locator) =>
  button.evaluate((element) => {
    const host = (element.getRootNode() as ShadowRoot).host ?? element;
    const frame = host.closest('.MuiCard-root')?.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      down: Math.round(box.top - (frame?.top ?? 0)),
      left: Math.round(box.left - (frame?.left ?? 0)),
      height: Math.round(box.height),
      border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
      radius: style.borderTopLeftRadius,
      size: style.fontSize,
      weight: style.fontWeight,
      color: style.color,
    };
  });

for (const [language, locale] of [
  ['en', 'en-US'],
  ['de', 'de-DE'],
] as const) {
  test.describe(language, () => {
    test.use({ locale, viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });

    test('a Gantt plan has its buttons where Leave has them, in one line', async ({ page }, info) => {
      const t = textsOf(language);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      const organization = await germanOrganization(alice, `Alike ${language} ${tag}`, language, 'Europe/Berlin');
      // In People, so that Leave has nothing to say over its calendar.
      const people = '/plugins/products/people';
      const own = await alice.library<{ id: string }>('POST', people, { name: 'Alice', fields: {} }, organization);
      await alice.library('POST', `${people}/${own.id}/link`, { user_id: alice.userId }, organization);
      for (const product of ['products.leave', 'products.gantt']) {
        await alice.app('POST', `/products/${product}`, { answers: {} }, organization);
      }
      await page.goto(`/o/${organization}/leave/calendar`);
      const theirs = page.locator('os-timeline .os-nav');
      const leave = {
        today: await look(theirs.locator('button[name="today"]')),
        back: await look(theirs.locator('button[name="back"]')),
      };

      const made = await alice.library<{ id: string }>(
        'POST',
        '/plugins/products/gantt/plans',
        { name: 'Relaunch', unit: 'day', access: 'open' },
        organization,
      );
      await page.goto(`/o/${organization}/gantt?plan=${made.id}`);
      const button = (code: string) => page.getByRole('button', { name: t(code), exact: true });
      await expect(page.locator('os-gantt .b-gantt')).toBeVisible();
      expect(await look(button('app.gantt.chart.today'))).toEqual(leave.today);
      // The arrow is a picture here and a letter there.
      const { size: _, weight: __, ...back } = await look(button('app.gantt.chart.back'));
      expect(leave.back).toMatchObject(back);
      await expect(page.getByRole('group', { name: t('app.gantt.chart.period') }).locator('+ h2')).toHaveText(/\d{4}/);

      // The title's line is one too, right over the frame.
      const head = page.locator('[data-page-actions]').locator('..');
      expect((await head.boundingBox())?.height).toBeLessThanOrEqual(40);

      for (const width of [1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        for (const code of ['chart.critical', 'plan.chart', 'plan.history', 'plan.undo', 'plan.redo']) {
          expect((await look(button(`app.gantt.${code}`))).down, `${code} at ${width}`).toBe(leave.today.down);
        }
      }
    });

    test('the line of buttons stays where it is, whatever the page says and shows', async ({ page }, info) => {
      const t = textsOf(language);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      const organization = await germanOrganization(alice, `Still ${language} ${tag}`, language, 'Europe/Berlin');
      await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
      const plans = '/plugins/products/gantt/plans';
      const made = await alice.library<{ id: string }>(
        'POST',
        plans,
        { name: 'Relaunch', unit: 'day', access: 'open' },
        organization,
      );
      // A task with a date, and one without, which has a list of its own.
      for (const [name, unscheduled] of [
        ['Design', false],
        ['Someday', true],
      ] as const) {
        const operation = { op: 'task.add', id: crypto.randomUUID(), name, unscheduled, after_id: null };
        await alice.library(
          'POST',
          `${plans}/${made.id}/changes`,
          { id: crypto.randomUUID(), operations: [operation] },
          organization,
        );
      }
      await page.goto(`/o/${organization}/gantt?plan=${made.id}`);
      const button = (code: string) => page.getByRole('button', { name: t(`app.gantt.${code}`), exact: true });
      const places = async () =>
        Promise.all(
          ['plan.chart', 'plan.history', 'plan.undo'].map(async (code) => {
            const at = await button(code).boundingBox();
            return [Math.round(at?.x ?? 0), Math.round(at?.y ?? 0)];
          }),
        );
      for (const width of [1280, 1680]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/o/${organization}/gantt?plan=${made.id}`);
        await expect(page.locator('os-gantt .b-gantt-task-wrap').first()).toBeVisible();
        await expect(page.locator('li').getByRole('button', { name: 'Someday', exact: true })).toBeVisible();
        const before = await places();
        for (const view of ['list', 'history', 'chart']) {
          await button(`plan.${view}`).click();
          expect(await places(), `${view} at ${width}`).toEqual(before);
        }
        // A task is renamed in its dialog, and that is taken back: the page says so.
        await page.locator('li').getByRole('button', { name: 'Someday', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel(t('app.gantt.plans.name')).fill('One day');
        await dialog.getByRole('button', { name: t('app.save') }).click();
        await expect(dialog).toBeHidden();
        await expect(page.locator('li').getByRole('button', { name: 'One day', exact: true })).toBeVisible();
        await button('plan.undo').click();
        await expect(page.locator('li').getByRole('button', { name: 'Someday', exact: true })).toBeVisible();
        await expect(page.locator('p[role="status"]').filter({ hasText: /\S/ })).toBeVisible();
        expect(await places(), `undone at ${width}`).toEqual(before);
        await page.screenshot({ path: info.outputPath(`undone-${width}.png`) });
      }
    });
  });
}
