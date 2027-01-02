/**
 * A Gantt plan's own fields, statuses and words (M12 spec §4.4), in English on a desktop and in German on a phone: a
 * number field with a total and a status are made and used on a task, the plan gets its own words, the field is removed
 * again after the question what is lost, and one undo brings all of it back. Then what the plan says of itself, with
 * more totals than its line has room for; and every dialog of the plan, which has room for the longest names.
 */
import type { Page } from '@playwright/test';
import { type Api, asPerson, PEOPLE } from './api';
import { choose } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, RUNS, said, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';

interface Plan {
  id: string;
  revision: number;
  tasks: { id: string; name: string; version: number; status: string | null; fields: Record<string, unknown> }[];
  settings: { fields: { key: string }[]; statuses: { key: string; name: string }[]; words: Record<string, string> };
}

/** An organization of Alice's with a plan: a group with two tasks, and a milestone. */
async function planned(alice: Api, name: string, language: Language) {
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const library = <T>(method: string, path: string, body?: unknown) =>
    alice.library<T>(method, `${PLANS}${path}`, body, organization);
  const { id } = await library<Plan>('POST', '', { name: 'Relaunch', unit: 'day', access: 'open' });
  const house = crypto.randomUUID();
  const add = (task: string, more: object) => ({ op: 'task.add', id: crypto.randomUUID(), name: task, ...more });
  const operations = [
    { ...add('House', {}), id: house },
    add('Dig', { parent_id: house, duration: 3 }),
    add('Pour', { parent_id: house, duration: 2 }),
    add('Approved', { milestone: true }),
  ];
  await library('POST', `/${id}/changes`, { id: crypto.randomUUID(), operations });
  return { address: `/o/${organization}/gantt?plan=${id}`, id, library, read: () => library<Plan>('GET', `/${id}`) };
}

const row = (page: Page, name: string) =>
  page.locator('tr[data-row]').filter({ has: page.getByRole('button', { name, exact: true }) });

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);
    const t = textsOf(run.language);

    test('a plan gets a field, a status and words of its own, and loses the field again', async ({ page }, info) => {
      test.setTimeout(120_000);
      const words = run.language === 'de' ? { group: 'Phase', gate: 'Gate' } : { group: 'phase', gate: 'gate' };
      await signIn(page, PEOPLE.alice, t);
      const plan = await planned(await asPerson(page), `Settings ${tagOf(run.language, info)}`, run.language);
      await page.goto(`${plan.address}&view=list`);
      const dialog = page.getByRole('dialog', { name: t('app.gantt.settings.title') });
      const open = async () => {
        await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Relaunch' }) }).click();
        await page.getByRole('menuitem', { name: t('app.gantt.settings.title') }).click();
        await expect(dialog).toBeVisible();
      };
      const part = (name: string) => dialog.getByRole('tab', { name: t(`app.gantt.settings.${name}`) }).click();

      await open();
      await dialog.getByRole('button', { name: t('app.fieldDefs.add') }).click();
      const field = dialog.getByRole('group', { name: t('app.fieldDefs.row', { n: 1 }) });
      await field.getByLabel(t('app.fieldDefs.label'), { exact: true }).fill('Budget');
      await choose(field.getByLabel(t('app.fieldDefs.type'), { exact: true }), t('app.fieldType.number'));
      await choose(field.getByLabel(t('app.gantt.total'), { exact: true }), t('app.gantt.total.kind.sum'));
      await part('statuses');
      await dialog.getByRole('button', { name: t('app.gantt.settings.status.add') }).click();
      const status = dialog.getByRole('group', { name: t('app.gantt.settings.status.row', { n: 4 }) });
      await status.getByLabel(t('app.gantt.plans.name'), { exact: true }).fill('Review');
      await part('words');
      const word = (of: string) =>
        dialog.getByLabel(t('app.gantt.settings.words.for', { word: t(`app.gantt.word.${of}`) }), { exact: true });
      await word('group').fill(words.group);
      await word('milestone').fill(words.gate);
      await dialog.getByRole('button', { name: t('app.save') }).click();
      await expect(dialog).toBeHidden();
      await expect(said(page, t('app.gantt.settings.saved'))).toBeVisible();

      // Both are used on a task; the group and the plan show what it comes to.
      await page.getByRole('button', { name: 'Dig', exact: true }).click();
      const task = page.getByRole('dialog');
      await task.getByLabel('Budget').fill('2400');
      await choose(task.getByLabel(t('app.gantt.dialog.status'), { exact: true }), 'Review');
      await task.getByRole('button', { name: t('app.save') }).click();
      await expect(task).toBeHidden();
      const amount = run.language === 'de' ? '2.400' : '2,400';
      await expect(row(page, 'Dig')).toContainText('Review');
      await expect(row(page, 'House')).toContainText(amount);
      await expect(page.getByText(`Budget: ${amount}`).first()).toBeVisible();

      // Its own words, and none of ours for them.
      await expect(row(page, 'Approved')).toContainText('Gate');
      const ours = new RegExp(`\\b(${['group', 'milestone'].map((of) => t(`app.gantt.word.${of}`)).join('|')})`, 'i');
      await expect(page.locator('main')).not.toContainText(ours);

      await open();
      await dialog.getByRole('button', { name: t('app.fieldDefs.remove') }).click();
      await dialog.getByRole('button', { name: t('app.save') }).click();
      const asking = page.getByRole('dialog', { name: t('app.gantt.settings.ask') });
      await expect(asking).toContainText('Budget');
      await expect(asking).toContainText(/\b1\b/);
      await asking.getByRole('button', { name: t('app.gantt.settings.ask.yes') }).click();
      await expect(dialog).toBeHidden();
      await expect(row(page, 'House')).not.toContainText(amount);
      expect((await plan.read()).settings.fields).toEqual([]);

      await page.getByRole('button', { name: t('app.gantt.plan.undo'), exact: true }).click();
      await expect(row(page, 'House')).toContainText(amount);
      const back = await plan.read();
      expect(back.settings.fields.map(({ key }) => key)).toEqual(['budget']);
      expect(back.tasks.find(({ name }) => name === 'Dig')?.fields).toEqual({ budget: 2400 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        run.use.viewport.width,
      );
    });

    test('a plan with many totals keeps its lines, and opens what has no room', async ({ page }, info) => {
      const wide = !run.use.isMobile;
      await signIn(page, PEOPLE.alice, t);
      const plan = await planned(await asPerson(page), `Totals ${tagOf(run.language, info)}`, run.language);
      const before = await plan.read();
      const fields = ['Budget', 'Kilometer', 'Personen', 'Gewicht', 'Lieferungen', 'Stunden'].map((label) => ({
        key: label.toLowerCase(),
        label,
        type: 'number',
      }));
      const totals = Object.fromEntries(fields.map(({ key }) => [key, 'sum']));
      await plan.library('PATCH', `/${plan.id}/settings`, { fields, totals, revision: before.revision });
      const dig = before.tasks.find(({ name }) => name === 'Dig');
      const values = Object.fromEntries(fields.map(({ key }, n) => [key, 12_345 + n]));
      const change = { op: 'task.change', id: dig?.id, version: dig?.version, fields: values };
      await plan.library('POST', `/${plan.id}/changes`, { id: crypto.randomUUID(), operations: [change] });

      for (const width of wide ? [1280, 1920] : [360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        // From the chart to the list and back: the bar looks otherwise over each.
        await page.goto(plan.address);
        for (const view of ['chart', 'list', 'chart']) {
          await page.getByRole('button', { name: t(`app.gantt.plan.${view}`), exact: true }).click();
          const names = ['chart', 'history', 'undo', 'redo'].map((name) => t(`app.gantt.plan.${name}`));
          names.push(t('app.gantt.plan.moreFor', { name: 'Relaunch' }));
          // At one moment and not one after another: the page is still changing from one view to the other.
          const bar = () =>
            page.getByRole('button').evaluateAll((buttons, wanted) => {
              const tops = buttons
                .filter((each) => wanted.includes(each.getAttribute('aria-label') ?? each.textContent ?? ''))
                .map((each) => each.getBoundingClientRect().top);
              return { buttons: tops.length, oneLine: Math.max(...tops) - Math.min(...tops) < 1 };
            }, names);
          const one = { buttons: names.length, oneLine: true };
          await expect.poll(bar, `the bar over the ${view} at ${width}`).toEqual(one);
        }
        const head = page.locator('[data-page-actions]').locator('..');
        if (wide) expect((await head.boundingBox())?.height, `at ${width}`).toBeLessThanOrEqual(40);
        // What shows is whole, and the rest is a press away.
        const more = head.getByRole('button', { name: /\d/ });
        const shown = head.getByText(/%/).first();
        const cut = await shown.evaluate((text) => text.scrollWidth - text.clientWidth);
        expect(cut, `at ${width}`).toBeLessThanOrEqual(1);
        const text = (await shown.textContent()) ?? '';
        const hidden = fields.filter(({ label }) => !text.includes(label)).map(({ label }) => label);
        if (hidden.length === 0) continue;
        await expect(more).toHaveText(`+${hidden.length}`);
        await more.click();
        const rest = page.getByRole('dialog').getByRole('listitem');
        await expect(rest).toHaveCount(hidden.length);
        await page.keyboard.press('Escape');
        await expect(rest).toHaveCount(0);
        await expect(more).toBeFocused();
      }
    });
  });
}

/** What stands in the page's dialog, or in its history, and is wider than the room for it, with what makes it so. */
const tooWide = (page: Page, within: string) =>
  page
    .locator(within)
    .last()
    .evaluate((root) => {
      const named = (part: Element) => `${part.tagName.toLowerCase()} "${(part.textContent ?? '').slice(0, 60)}"`;
      return [root, ...root.querySelectorAll('*')].flatMap((box) => {
        const by = box.scrollWidth - box.clientWidth;
        if (by <= 0 || box.matches('textarea') || !['auto', 'scroll'].includes(getComputedStyle(box).overflowX))
          return [];
        const edge = box.getBoundingClientRect().left + box.clientLeft + box.clientWidth - box.scrollLeft;
        const over = [...box.querySelectorAll('*')].filter((part) => part.getBoundingClientRect().right > edge + 1);
        return [`${by} px: ${over.map(named).slice(-3).join(', ')}`];
      });
    });

const LONG = 'Konzeptfreigabe durch die Geschäftsführung, den Betriebsrat und die Datenschutzbeauftragte';
const LONG_WORD = 'Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung';

for (const language of ['en', 'de'] as const) {
  for (const { on, widths, use } of [
    { on: 'a desktop', widths: [1280], use: RUNS[0].use },
    { on: 'a phone', widths: [360, 320], use: RUNS[1].use },
  ]) {
    test.describe(`with long names on ${on}, in ${language}`, () => {
      test.use({ ...use, locale: language === 'de' ? 'de-DE' : 'en-US' });
      const t = textsOf(language);

      test('no dialog of a plan is wider inside than its frame', async ({ page }, info) => {
        test.setTimeout(90_000);
        await signIn(page, PEOPLE.alice, t);
        const plan = await planned(await asPerson(page), `Room ${on} ${tagOf(language, info)}`, language);
        const before = await plan.read();
        const id = (name: string) => before.tasks.find((task) => task.name === name)?.id ?? '';
        const options = [LONG, LONG_WORD].map((label, n) => ({ value: `o${n}`, label }));
        await plan.library('PATCH', `/${plan.id}/settings`, {
          fields: [
            { key: 'cost', label: LONG_WORD, type: 'number' },
            { key: 'firm', label: LONG, type: 'text' },
            { key: 'urgency', label: 'Urgency', type: 'select', options },
            { key: 'several', label: 'Several', type: 'select', options, multiple: true },
            { key: 'delivery', label: 'Delivery', type: 'date' },
            { key: 'ordered', label: LONG, type: 'boolean' },
          ],
          totals: { cost: 'average' },
          revision: before.revision,
        });
        const change = (name: string, more: object) => {
          const task = before.tasks.find((each) => each.name === name);
          return { op: 'task.change', id: task?.id, version: task?.version, ...more };
        };
        const link = (from: string, to: string) => ({
          op: 'link.add',
          id: crypto.randomUUID(),
          source_id: id(from),
          target_id: id(to),
          type: 'fs',
          lag: 2,
        });
        await plan.library('POST', `/${plan.id}/changes`, {
          id: crypto.randomUUID(),
          operations: [
            change('House', { name: LONG }),
            change('Dig', { name: `${LONG} (1)`, fields: { cost: 1234567.5, urgency: 'o0', several: ['o0', 'o1'] } }),
            change('Pour', { name: LONG_WORD }),
            link('Dig', 'Pour'),
            link('Pour', 'Approved'),
          ],
        });

        const dialog = '[role="dialog"]';
        const list = `${plan.address}&view=list`;
        const menu = async (entry: string) => {
          await page.goto(list);
          await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Relaunch' }) }).click();
          await page.getByRole('menuitem', { name: entry }).click();
        };
        const part = (name: string) => page.getByRole('tab', { name: t(`app.gantt.settings.${name}`) }).click();
        const views: [string, () => Promise<unknown>][] = [
          ['a task', () => page.goto(`${list}&task=${id('Dig')}`)],
          ['a task between two', () => page.goto(`${list}&task=${id('Pour')}`)],
          ['a milestone', () => page.goto(`${list}&task=${id('Approved')}`)],
          ['a group', () => page.goto(`${list}&task=${id('House')}`)],
          ['a new task', () => page.goto(`${list}&task=new`)],
          ['the plan', () => menu(t('app.gantt.plans.edit'))],
          ['its people', () => menu(t('app.gantt.plan.people'))],
          ['its fields', () => menu(t('app.gantt.settings.title'))],
          ['its statuses', () => part('statuses')],
          ['its words', () => part('words')],
          [
            'the question',
            async () => {
              await part('fields');
              await page
                .getByRole('button', { name: t('app.fieldDefs.remove') })
                .first()
                .click();
              await page.getByRole('button', { name: t('app.save') }).click();
              await expect(page.getByRole('dialog', { name: t('app.gantt.settings.ask') })).toBeVisible();
            },
          ],
          ['the history', () => page.goto(`${plan.address}&view=history`)],
        ];
        const found: Record<string, string[]> = {};
        for (const width of widths) {
          await page.setViewportSize({ width, height: 800 });
          for (const [view, open] of views) {
            await open();
            const within = view === 'the history' ? 'main' : dialog;
            await expect(page.locator(within).last()).toBeVisible();
            // Not the saving button behind the question, which waits for the answer.
            await expect(page.locator('[aria-busy="true"]:not(button)')).toHaveCount(0);
            await page.evaluate(() => document.fonts.ready);
            const wide = await tooWide(page, within);
            // Which of the two waits for the other is read, not guessed. A phone's own list can't wrap it.
            const links = page.locator('[data-link] [role="combobox"]');
            for (const sentence of await links.all()) {
              if (await sentence.evaluate((each) => each.scrollWidth > each.clientWidth + 1))
                wide.push('a link is cut');
            }
            if (wide.length > 0) found[`${view} at ${width}`] = wide;
          }
        }
        expect(found).toEqual({});
      });
    });
  }
}

test.describe('with a mouse and a keyboard', () => {
  test.use(RUNS[0].use);
  const t = textsOf('en');

  test('own fields and the status are typed in the chart’s table, but not a group’s', async ({ page }, info) => {
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Cells ${tagOf('en', info)}`, 'en');
    const before = await plan.read();
    await plan.library('PATCH', `/${plan.id}/settings`, {
      fields: [{ key: 'cost', label: 'Cost', type: 'number' }],
      totals: { cost: 'sum' },
      revision: before.revision,
    });
    await page.goto(plan.address);
    const id = (name: string) => before.tasks.find((task) => task.name === name)?.id ?? '';
    const cell = (name: string, key: string) =>
      page.locator(`os-gantt .b-grid-sub-grid-locked .b-grid-row[data-id="${id(name)}"] [data-column="osg-${key}"]`);
    const now = async (name: string) => (await plan.read()).tasks.find((task) => task.name === name);
    const typing = () =>
      page.evaluate(() => document.querySelector('os-gantt')?.shadowRoot?.activeElement?.tagName === 'INPUT');

    // The table is narrower than its columns: those at its end are scrolled to, and only then have cells.
    await cell('Dig', 'name').hover();
    await page.mouse.wheel(1000, 0);
    await cell('Dig', 'field:cost').dblclick();
    await expect.poll(typing).toBe(true);
    await page.keyboard.type('1250.5');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await now('Dig'))?.fields).toEqual({ cost: 1250.5 });
    await expect(cell('House', 'field:cost')).toHaveText('1,250.5');

    await cell('Pour', 'status').dblclick();
    await expect.poll(typing).toBe(true);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('In pro');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await now('Pour'))?.status).toBe('doing');
    await expect(cell('Pour', 'status')).toHaveText('In progress');

    for (const key of ['field:cost', 'status']) {
      await expect(cell('House', key)).toHaveAttribute('aria-readonly', 'true');
      // As on its dates: the dialog opens, which says where the value comes from.
      await cell('House', key).dblclick();
      await expect(page.getByRole('dialog')).toContainText(t('app.gantt.dialog.groupTotals'));
      expect(await typing(), key).toBe(false);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  test('a status that is done from now on takes its tasks along, also when the answer is lost', async ({
    page,
  }, info) => {
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Done ${tagOf('en', info)}`, 'en');
    const dig = async () => (await plan.read()).tasks.find(({ name }) => name === 'Dig');
    const { id, version } = (await dig()) ?? {};
    const change = { op: 'task.change', id, version, status: 'doing', progress: 40 };
    await plan.library('POST', `/${plan.id}/changes`, { id: crypto.randomUUID(), operations: [change] });
    await page.goto(`${plan.address}&view=list`);
    await expect(row(page, 'Dig')).toContainText('40%');
    // The first save is carried out, and its answer never comes: it is sent again.
    let saves = 0;
    await page.route('**/gantt/plans/*/settings', async (route) => {
      saves += 1;
      if (saves > 1) return route.continue();
      await route.fetch();
      return route.abort();
    });
    await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Relaunch' }) }).click();
    await page.getByRole('menuitem', { name: t('app.gantt.settings.title') }).click();
    const dialog = page.getByRole('dialog', { name: t('app.gantt.settings.title') });
    await dialog.getByRole('tab', { name: t('app.gantt.settings.statuses') }).click();
    const status = dialog.getByRole('group', { name: t('app.gantt.settings.status.row', { n: 2 }) });
    await choose(status.getByLabel(t('app.gantt.settings.status.category'), { exact: true }), 'Done');
    await dialog.getByRole('button', { name: t('app.save') }).click();
    const asking = page.getByRole('dialog', { name: t('app.gantt.settings.ask') });
    await expect(asking).toContainText('“In progress” counts as “Done” from now on: 1 task goes to 100%.');
    expect(saves).toBe(0);
    await asking.getByRole('button', { name: t('app.gantt.settings.ask.yes') }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    expect(saves).toBe(2);
    await expect(row(page, 'Dig')).toContainText('100%');
    expect(await dig()).toMatchObject({ status: 'doing', progress: 100 });
  });

  test('the settings are changed with the keyboard alone', async ({ page }, info) => {
    await signIn(page, PEOPLE.alice, t);
    const plan = await planned(await asPerson(page), `Keys ${tagOf('en', info)}`, 'en');
    await page.goto(`${plan.address}&view=list`);
    const more = page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Relaunch' }) });
    await more.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Plan');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: t('app.gantt.settings.title') });
    const tab = (name: string) => dialog.getByRole('tab', { name: t(`app.gantt.settings.${name}`) });
    await expect(dialog).toBeVisible();
    // The three parts are one stop for Tab; the arrows go from one to the next.
    for (let n = 0; n < 4 && !(await tab('fields').evaluate((each) => each === document.activeElement)); n += 1) {
      await page.keyboard.press('Tab');
    }
    await expect(tab('fields')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tab('statuses')).toBeFocused();
    await expect(tab('statuses')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Tab');
    await page.keyboard.type('step');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();
    expect((await plan.read()).settings.words).toEqual({ task: 'step' });
    await expect(page.getByRole('link', { name: 'Add step' })).toBeVisible();
  });
});
