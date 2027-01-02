/**
 * Done when A (M12 spec §12.1): a planner makes a plan, adds a phase, draws three tasks and links them, drags the
 * first, sees the chain and the finish move and why the last stands where it does, shows the critical path and takes
 * the drag back, while a colleague with the plan open sees each step without reloading. In English and light, and in
 * German and dark. Then a plan made with the keyboard alone.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, asPerson, invite, PEOPLE, personFor } from './api';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf } from './products';
import { signIn } from './session';
import { textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';
const DESKTOP = { viewport: { width: 1400, height: 800 }, hasTouch: false, isMobile: false };

interface Task {
  id: string;
  name: string;
  start: string;
  parent_id: string | null;
}
interface Plan {
  end: string | null;
  tasks: Task[];
  links: { source_id: string; target_id: string; type: string }[];
}

const planOf = (api: Api, organization: string, id: string) =>
  api.library<Plan>('GET', `${PLANS}/${id}`, undefined, organization);

const chart = (page: Page) => page.locator('os-gantt');
/** The line under the plan's name: its dates and how much is done. */
const dates = (page: Page) => page.getByRole('paragraph').filter({ hasText: /%/ }).first();
const names = (page: Page) => page.locator('os-gantt .b-grid-sub-grid-locked');
const bar = (page: Page, id: string) => page.locator(`os-gantt .b-gantt-task-wrap[data-task-id="${id}"]`).first();
const nameCell = (page: Page, id: string) =>
  page.locator(`os-gantt .b-grid-sub-grid-locked .b-grid-row[data-id="${id}"] [data-column="osg-name"]`).first();

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (!found) throw new Error(`nothing drawn: ${target}`);
  return { ...found, middle: found.y + found.height / 2 };
}

/** Where `target` is once it has stopped gliding there: a bar moves to its new place in a moment. */
async function resting(target: Locator) {
  let before = await box(target);
  await expect
    .poll(
      async () => {
        const now = await box(target);
        const moved = Math.abs(now.x - before.x) + Math.abs(now.y - before.y);
        before = now;
        return moved;
      },
      { intervals: [250] },
    )
    .toBeLessThan(0.5);
  return before;
}

async function pull(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
}

const RUNS = [
  { title: 'in English, light', language: 'en', locale: 'en-US', colorScheme: 'light' },
  { title: 'in German, dark', language: 'de', locale: 'de-DE', colorScheme: 'dark' },
] as const;

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use({ ...DESKTOP, locale: run.locale, colorScheme: run.colorScheme });

    test('a plan is drawn, linked, dragged and taken back, and a colleague sees each step', async ({
      page,
      browser,
    }, info) => {
      test.setTimeout(150_000);
      const t = textsOf(run.language);
      const tag = `${run.language}-${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const organization = await germanOrganization(alice, `Build ${tag}`, run.language, 'Europe/Berlin');
      await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
      const bob = personFor('bob', info.retry);
      await invite(alice, organization, bob);

      await page.goto(`/o/${organization}/gantt`);
      await page
        .getByRole('link', { name: t('app.gantt.plans.new') })
        .first()
        .click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(t('app.gantt.plans.name')).fill('House');
      await dialog.getByRole('button', { name: t('app.gantt.plan.form.create') }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'House' })).toBeVisible();
      const plan = new URL(page.url()).searchParams.get('plan') ?? '';
      const tasks = async () => (await planOf(alice, organization, plan)).tasks;
      const named = async (name: string) => (await tasks()).find((task) => task.name === name);

      // The colleague opens the plan now, and is never reloaded.
      const theirs = await pageOf(browser, { ...DESKTOP, locale: run.locale, colorScheme: run.colorScheme }, bob, t);
      await theirs.goto(`/o/${organization}/gantt?plan=${plan}`);
      await expect(chart(theirs)).toBeVisible();

      // A phase.
      await page.getByRole('link', { name: t('app.gantt.task.add') }).click();
      await dialog.getByLabel(t('app.gantt.plans.name')).fill('Groundwork');
      await dialog.getByRole('button', { name: t('app.gantt.task.addIt'), exact: true }).click();
      await expect(dialog).toBeHidden();
      const phase = (await named('Groundwork'))?.id ?? '';
      await expect(names(theirs)).toContainText('Groundwork');

      // Three tasks, drawn below the last row, and put into the phase.
      const newTask = t('app.gantt.chart.newTask');
      const drawn: string[] = [];
      await expect(bar(page, phase)).toBeVisible();
      const day = (await box(bar(page, phase))).width; // the phase is a day long as yet
      const today = page.getByRole('button', { name: t('app.gantt.chart.today') });
      for (const name of ['Dig', 'Pour', 'Build']) {
        const last = await box(names(page).locator('.b-grid-row').last());
        await today.click();
        const from = await box(bar(page, phase));
        const y = last.y + last.height + 20;
        await pull(page, [from.x + 4, y], [from.x + 4 + day * 3, y]);
        await expect.poll(async () => (await tasks()).filter((task) => task.name === newTask).length).toBe(1);
        const id = (await named(newTask))?.id ?? '';
        drawn.push(id);
        await nameCell(page, id).dblclick();
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type(name);
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await named(name))?.id).toBe(id);
        await page.keyboard.press('Escape');
        await nameCell(page, id).click();
        await page.keyboard.press('Alt+Shift+ArrowRight');
        await expect.poll(async () => (await named(name))?.parent_id).toBe(phase);
        await expect(names(theirs)).toContainText(name);
      }
      const [dig = '', pour = '', build = ''] = drawn;

      // Linked, bar to bar.
      for (const [source, target] of [
        [dig, pour],
        [pour, build],
      ] as const) {
        await today.click();
        await expect(bar(page, target)).toBeInViewport({ ratio: 1 });
        await resting(bar(page, source));
        await bar(page, source).hover();
        const knob = await box(bar(page, source).locator('.b-sch-terminal-end'));
        await page.mouse.move(knob.x + knob.width / 2, knob.middle);
        await page.mouse.down();
        const at = await resting(bar(page, target));
        await page.mouse.move(at.x + at.width / 2, at.middle, { steps: 6 });
        const end = await box(bar(page, target).locator('.b-sch-terminal-start'));
        await page.mouse.move(end.x + end.width / 2, end.middle, { steps: 3 });
        await page.mouse.up();
        await expect
          .poll(async () => (await planOf(alice, organization, plan)).links.map((link) => link.source_id))
          .toContain(source);
      }
      const lines = (of: Page) => of.locator('os-gantt .b-sch-dependency:not(.b-click-area)');
      await expect.poll(() => lines(theirs).count()).toBeGreaterThanOrEqual(2);

      // The first is dragged: the chain and the finish move, for both.
      const state = async () => {
        const now = await planOf(alice, organization, plan);
        const start = (id: string) => now.tasks.find((task) => task.id === id)?.start;
        return { dig: start(dig), pour: start(pour), build: start(build), end: now.end };
      };
      await expect.poll(async () => ((await state()).pour ?? '') > ((await state()).dig ?? '')).toBe(true);
      const before = await state();
      const heading = await dates(page).textContent();
      /** How far right of the first the last stands on the colleague's chart, wherever that is scrolled to. */
      const apart = async () => (await box(bar(theirs, build))).x - (await box(bar(theirs, dig))).x;
      await expect.poll(apart).toBeGreaterThan(0);
      await resting(bar(theirs, build));
      const theirsAt = (await box(bar(theirs, build))).x;
      const apartAt = await apart();
      await today.click();
      await expect(bar(page, dig)).toBeInViewport({ ratio: 1 });
      const from = await resting(bar(page, dig));
      await pull(page, [from.x + from.width / 2, from.middle], [from.x + from.width / 2 + day * 3, from.middle]);
      await expect.poll(async () => (await state()).build).not.toBe(before.build);
      const moved = await state();
      expect(moved.end).not.toBe(before.end);
      await expect.poll(() => dates(page).textContent()).not.toBe(heading);
      await expect.poll(async () => (await box(bar(theirs, build))).x).toBeGreaterThan(theirsAt + day);

      // The last says what holds it.
      const because = run.language === 'en' ? /Starts on .* because “Pour” ends on/ : /weil „Pour“ am .* endet/;
      await resting(bar(page, build));
      // A tooltip comes a moment after the pointer does, and not at all over a bar that was drawn anew meanwhile.
      await expect(async () => {
        await page.mouse.move(0, 0);
        await bar(page, build).hover();
        await expect(page.getByText(because).first()).toBeVisible({ timeout: 2_000 });
      }).toPass();
      await page.mouse.move(0, 0);

      // The critical path: in a window of this width it is in the menu "View".
      await page.getByRole('button', { name: t('app.gantt.view.named', { name: t('app.gantt.view.all') }) }).click();
      await page.getByRole('menuitemcheckbox', { name: t('app.gantt.chart.critical') }).click();
      await expect(bar(page, build).locator('.osg-mark-critical')).toBeVisible();

      // The drag is taken back, for both.
      await page.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true }).click();
      await expect.poll(state).toEqual(before);
      // Within half a day: the drag was three, and a browser may draw a bar a few pixels from where it had it.
      await expect.poll(async () => Math.abs((await apart()) - apartAt)).toBeLessThan(day / 2);
      await theirs.context().close();
    });
  });
}

test.describe('with the keyboard alone', () => {
  test.use({ ...DESKTOP, locale: 'en-US' });

  test('a plan with three linked tasks', async ({ page, browserName }, info) => {
    test.setTimeout(150_000);
    const t = textsOf('en');
    // Safari's Tab stops at fields alone unless Option is held.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    const tag = `${info.project.name}${info.retry}-${info.repeatEachIndex}`;
    await signIn(page, PEOPLE.alice, t);
    const alice = await asPerson(page);
    const organization = await germanOrganization(alice, `Keys ${tag}`, 'en', 'Europe/Berlin');
    await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);

    const focused = (target: Locator) =>
      target.evaluate((element) => {
        let at: Node | null = document.activeElement;
        while (at instanceof Element && at.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
        // out of a shadow root too, which `contains` doesn't cross
        for (; at; at = at.parentNode ?? (at instanceof ShadowRoot ? at.host : null)) if (at === element) return true;
        return false;
      });
    /** Tab until `target` has the focus: it can be reached, or the test fails. */
    const tabTo = async (target: Locator) => {
      await expect(target).toBeVisible();
      const seen: string[] = [];
      for (let presses = 0; presses < 80; presses += 1) {
        if (await focused(target)) return;
        await page.keyboard.press(tab);
        seen.push(
          await page.evaluate(() => {
            let at = document.activeElement;
            while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
            return `${at?.tagName}.${at?.className.toString().slice(0, 30)} ${at?.textContent?.slice(0, 20)}`;
          }),
        );
      }
      throw new Error(`Tab never reaches ${target}; it went ${seen.join(' | ')}`);
    };
    const press = async (target: Locator) => {
      await tabTo(target);
      await page.keyboard.press('Enter');
    };

    await page.goto(`/o/${organization}/gantt`);
    await press(page.getByRole('link', { name: t('app.gantt.plans.new') }).first());
    const dialog = page.getByRole('dialog');
    await tabTo(dialog.getByLabel(t('app.gantt.plans.name')));
    await page.keyboard.type('Move');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Move' })).toBeVisible();
    await expect(dialog).toBeHidden();
    const plan = new URL(page.url()).searchParams.get('plan') ?? '';

    for (const name of ['Pack', 'Drive', 'Unpack']) {
      await press(page.getByRole('link', { name: t('app.gantt.task.add') }));
      await tabTo(dialog.getByLabel(t('app.gantt.plans.name')));
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await expect(dialog).toBeHidden();
    }
    const tasks = async () => (await planOf(alice, organization, plan)).tasks;
    const id = async (name: string) => (await tasks()).find((task) => task.name === name)?.id ?? '';
    const start = async (name: string) => (await tasks()).find((task) => task.name === name)?.start ?? '';

    // The views are one stop of Tab, and the arrows go among them.
    const view = (key: string) => page.getByRole('button', { name: t(`app.gantt.plan.${key}`), exact: true });
    // Linked in the dialog, from the list.
    await tabTo(view('chart'));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    for (const [task, earlier] of [
      ['Drive', 'Pack'],
      ['Unpack', 'Drive'],
    ] as const) {
      await press(page.getByRole('button', { name: task, exact: true }));
      const field = dialog.getByRole('combobox', { name: t('app.gantt.dialog.add.before') });
      await tabTo(field);
      await page.keyboard.press('ArrowDown');
      const option = page.getByRole('option', { name: earlier, exact: true });
      await expect(option).toBeVisible();
      // The focus stays in the field, which names the option the arrows are on.
      const marked = async () =>
        (await field.getAttribute('aria-activedescendant')) === (await option.getAttribute('id'));
      for (let i = 0; i < 5 && !(await marked()); i += 1) await page.keyboard.press('ArrowDown');
      await expect.poll(marked).toBe(true);
      await page.keyboard.press('Enter');
      await press(dialog.getByRole('button', { name: t('app.save') }));
      await expect(dialog).toBeHidden();
    }
    expect((await planOf(alice, organization, plan)).links).toHaveLength(2);

    // Back on the chart, the first task is moved a day by its keys, and the two after it follow.
    await tabTo(view('list')); // the stop is at the view that shows
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await expect(bar(page, await id('Unpack'))).toBeVisible();
    const before = [await start('Pack'), await start('Drive'), await start('Unpack')];
    await tabTo(chart(page));
    const pack = nameCell(page, await id('Pack'));
    // from the head of the first column: down into the plan, and across to the name
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focused(pack)).toBe(true);
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(() => start('Unpack')).not.toBe(before[2]);
    expect(await start('Pack')).not.toBe(before[0]);
    expect(await start('Drive')).not.toBe(before[1]);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => start('Unpack')).toBe(before[2]);
  });
});
