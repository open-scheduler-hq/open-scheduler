/**
 * A Gantt plan's saved views (M12 spec §5.1), in English on a desktop, where they are on the chart, and in German on a
 * phone, in its list: filtered, sorted, grouped and colored; saved for oneself and for everybody; what a filter hides
 * isn't deleted unseen; all of it is there again after a reload; and somebody who only reads the plan sees the shared
 * view, not the personal one, and what changes in it at once.
 */
import type { Page } from '@playwright/test';
import { type Api, asPerson, invite, PEOPLE, personFor } from './api';
import { choose } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf, RUNS, said, type T, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PLANS = '/plugins/products/gantt/plans';

/** An organization of Alice's with a plan: two groups with tasks in them, one beside them, and a field with choices. */
async function planned(alice: Api, name: string, language: Language) {
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const library = <Answer>(method: string, path: string, body?: unknown) =>
    alice.library<Answer>(method, `${PLANS}${path}`, body, organization);
  const made = await library<{ id: string; revision: number }>('POST', '', { name: 'Relaunch', access: 'open' });
  const options = ['Low', 'High'].map((label) => ({ value: label.toLowerCase(), label }));
  const fields = [{ key: 'risk', label: 'Risk', type: 'select', options }];
  await library('PATCH', `/${made.id}/settings`, { fields, revision: made.revision });
  const [house, garden] = [crypto.randomUUID(), crypto.randomUUID()];
  const add = (task: string, more: object) => ({ op: 'task.add', id: crypto.randomUUID(), name: task, ...more });
  const operations = [
    { ...add('House', {}), id: house },
    add('Roof', { parent_id: house, duration: 3, status: 'doing', fields: { risk: 'high' } }),
    add('Walls', { parent_id: house, duration: 2 }),
    { ...add('Garden', {}), id: garden },
    add('Path', { parent_id: garden, duration: 2 }),
    add('Paint', { duration: 1, status: 'done', fields: { risk: 'low' } }),
  ];
  await library('POST', `/${made.id}/changes`, { id: crypto.randomUUID(), operations });
  const names = async () => (await library<{ tasks: { name: string }[] }>('GET', `/${made.id}`)).tasks.length;
  const idOf = (name: string) => operations.find((each) => each.name === name)?.id;
  /** Lets each of `tasks` begin once the one before it has ended. */
  const link = async (...tasks: string[]) => {
    const links = tasks.slice(1).map((name, n) => {
      const ends = { source_id: idOf(tasks[n] ?? ''), target_id: idOf(name) };
      return { op: 'link.add', id: crypto.randomUUID(), ...ends, type: 'fs', lag: 0 };
    });
    await library('POST', `/${made.id}/changes`, { id: crypto.randomUUID(), operations: links });
  };
  return { address: `/o/${organization}/gantt?plan=${made.id}`, organization, names, link, idOf };
}

/** The page of a plan, as its reader uses it: on the chart, or in the list of a phone. */
function planPage(page: Page, t: T, phone: boolean) {
  const view = (name: string, changed = false) =>
    page.getByRole('button', { name: t(`app.gantt.view.${changed ? 'changed' : 'named'}`, { name }), exact: true });
  const menu = async () => {
    await page.getByRole('button', { name: new RegExp(`^${t('app.gantt.view.named', { name: '' })}`) }).click();
    return page.getByRole('menu');
  };
  const dialog = (key: string) => page.getByRole('dialog', { name: t(key), exact: true });
  /** The names of the rows, in their order. */
  const rows = () =>
    phone
      ? page
          .locator('tr[data-row]')
          .evaluateAll((all) =>
            all.map((row) => (row.querySelector('td button, th button') ?? row).textContent?.trim()),
          )
      : page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row').evaluateAll((all) =>
          all
            .filter((row) => !row.querySelector('.osg-add'))
            .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
            .map((row) => row.querySelector('[data-column="osg-name"]')?.textContent?.trim()),
        );
  return {
    view,
    dialog,
    shows: (names: string[]) => expect.poll(rows).toEqual(names),
    pick: async (key: string, params?: Record<string, string>) => {
      await (await menu()).getByRole('menuitem', { name: t(key, params), exact: true }).click();
    },
    choose: async (name: string) => {
      await (await menu()).getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
      await expect(page.getByRole('menu')).toHaveCount(0);
    },
    entries: async () => {
      const entries = await (await menu()).locator('[role^="menuitem"]').allTextContents();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      return entries;
    },
    search: async (words: string) => {
      await page.getByRole('button', { name: new RegExp(`^${t('app.gantt.filter.title')}`) }).click();
      const panel = dialog('app.gantt.filter.title');
      await panel.getByRole('searchbox').fill(words);
      // A phone's dialog covers the rows, and goes with its own button.
      if (phone) await panel.getByRole('button', { name: t('app.gantt.filter.show'), exact: true }).click();
      else {
        await expect(page.getByRole('button', { name: `${t('app.gantt.filter.title')} (1)` })).toBeVisible();
        await page.keyboard.press('Escape');
      }
      await expect(panel).toBeHidden();
    },
    saveAs: async (name: string, shared: boolean) => {
      await (await menu()).getByRole('menuitem', { name: t('app.gantt.view.saveAs'), exact: true }).click();
      const form = dialog('app.gantt.view.saveAs.title');
      await form.getByLabel(t('app.gantt.plans.name')).fill(name);
      if (shared) await form.getByRole('checkbox', { name: t('app.gantt.view.share') }).check();
      await form.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(form).toBeHidden();
      await expect(said(page, t('app.gantt.view.saved', { name }))).toBeVisible();
      await expect(view(name)).toBeVisible();
    },
  };
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);
    const t = textsOf(run.language);
    const phone = run.use.isMobile;
    const all = t('app.gantt.view.all');

    test('a plan is filtered, grouped and colored, saved as views, and is as it was after a reload', async ({
      page,
      browser,
    }, info) => {
      test.setTimeout(180_000);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const plan = await planned(alice, `Views ${tagOf(run.language, info)}`, run.language);
      await page.goto(plan.address);
      const own = planPage(page, t, phone);
      await own.shows(['House', 'Roof', 'Walls', 'Garden', 'Path', 'Paint']);

      // The groups above what is found stay, and so does the filter, in a view of Alice's own.
      await own.search('roof');
      await own.shows(['House', 'Roof']);
      await own.saveAs('Roof only', false);

      // A group with a task that the filter hides is deleted only after the question says so.
      if (phone) {
        await page.getByRole('button', { name: 'House', exact: true }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Gruppe löschen', exact: true }).click();
      } else {
        const house = page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row').filter({ hasText: 'House' });
        await house.locator('[data-column="osg-number"]').click();
        await page.keyboard.press('Delete');
      }
      const [, one = ''] = /one \{([^}]*)\}/.exec(t('app.gantt.view.hidden')) ?? [];
      const hidden = one.replace('#', '1');
      await expect(page.getByText(hidden)).toBeVisible();
      expect(await plan.names()).toBe(6);
      await page
        .getByRole('button', { name: t(`app.gantt.plan.${phone ? 'delete' : 'deleteYes'}`), exact: true })
        .last()
        .click();
      await expect.poll(plan.names).toBe(3);
      await expect(page.getByText(t('app.gantt.view.nothing'))).toBeVisible();
      await page
        .getByRole('button', { name: t('app.gantt.plan.undo'), exact: true })
        .first()
        .click();
      await expect.poll(plan.names).toBe(6);
      await own.shows(['House', 'Roof']);

      // From here all tasks again: sorted, under a heading for each status, and colored by the plan's own field.
      await own.choose(all);
      await own.pick('app.gantt.view.sort');
      const sorting = own.dialog('app.gantt.view.sort.title');
      await choose(sorting.getByLabel(t('app.gantt.view.sort.by'), { exact: true }), t('app.gantt.task.name'));
      await choose(
        sorting.getByLabel(t('app.gantt.view.sort.direction'), { exact: true }),
        t('app.gantt.view.sort.down'),
      );
      await choose(sorting.getByLabel(t('app.gantt.view.groupBy'), { exact: true }), t('app.gantt.dialog.status'));
      await sorting.getByRole('button', { name: t('app.gantt.view.apply'), exact: true }).click();
      await expect(sorting).toBeHidden();
      const [todo, doing, done] =
        run.language === 'de' ? ['Offen', 'In Arbeit', 'Erledigt'] : ['To do', 'In progress', 'Done'];
      const grouped = [`${todo} (2)`, 'Walls', 'Path', `${doing} (1)`, 'Roof', `${done} (1)`, 'Paint'];
      await own.shows(grouped);
      await own.pick('app.gantt.view.color');
      const colors = own.dialog('app.gantt.view.color.title');
      await colors.getByRole('radio', { name: 'Risk', exact: true }).check();
      await colors.getByRole('button', { name: t('app.gantt.view.apply'), exact: true }).click();
      await expect(colors).toBeHidden();
      const legend = page.getByRole('list', { name: t('app.gantt.view.legend') }).getByRole('listitem');
      await expect(legend).toHaveText(['Low', 'High', t('app.gantt.view.heading.empty')]);
      await own.saveAs('By status', true);

      // Another tab, or the next morning.
      await page.reload();
      await expect(own.view('By status')).toBeVisible();
      await own.shows(grouped);
      await expect(legend).toHaveCount(3);

      // Somebody who only reads the plan: the shared one is theirs to choose, and what Alice has for herself isn't there.
      const bob = personFor('bob', info.retry);
      await invite(alice, plan.organization, bob);
      const other = await pageOf(browser, run.use, bob, t);
      await other.goto(plan.address);
      const theirs = planPage(other, t, phone);
      await theirs.shows(['House', 'Roof', 'Walls', 'Garden', 'Path', 'Paint']);
      const entries = await theirs.entries();
      expect(entries.some((entry) => entry.startsWith('By status'))).toBe(true);
      expect(entries.some((entry) => entry.startsWith('Roof only'))).toBe(false);
      await theirs.choose('By status');
      await theirs.shows(grouped);
      expect(await theirs.entries()).not.toContain(t('app.gantt.view.manage'));
      // They may keep one for themselves, and share none.
      await theirs.pick('app.gantt.view.saveAs');
      await expect(theirs.dialog('app.gantt.view.saveAs.title')).toBeVisible();
      await expect(other.getByRole('checkbox', { name: t('app.gantt.view.share') })).toHaveCount(0);
      await other.keyboard.press('Escape');
      await expect(theirs.dialog('app.gantt.view.saveAs.title')).toBeHidden();

      // Alice changes it for everybody, after the page says so: Bob sees it without doing anything.
      await own.search('pa');
      await expect(own.view('By status', true)).toBeVisible();
      const save = ['app.gantt.view.save', { name: 'By status' }] as const;
      await own.pick(...save);
      const saving = page.getByRole('dialog', { name: t(...save) });
      await expect(saving).toContainText(t('app.gantt.view.save.shared'));
      await saving.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(saving).toBeHidden();
      await theirs.shows([`${todo} (1)`, 'Path', `${done} (1)`, 'Paint']);
      await other.context().close();

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        run.use.viewport.width,
      );
    });

    test('a dialog moves no row while a filter is on, and says how many hidden tasks a change moved', async ({
      page,
    }, info) => {
      test.setTimeout(120_000);
      await signIn(page, PEOPLE.alice, t);
      const plan = await planned(await asPerson(page), `Links ${tagOf(run.language, info)}`, run.language);
      await plan.link('Roof', 'Walls', 'Path');
      await page.goto(plan.address);
      const own = planPage(page, t, phone);
      const dialog = page.getByRole('dialog', { name: /Roof/ });
      const down = dialog.getByRole('button', { name: t('app.gantt.dialog.move.down'), exact: true });
      const why = dialog.getByText(t('app.gantt.view.fixed'));

      await page.goto(`${plan.address}&task=${plan.idOf('Roof')}`);
      await expect(down).toBeEnabled();
      await expect(why).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await own.search('roof');
      await own.shows(['House', 'Roof']);
      await page.goto(`${plan.address}&task=${plan.idOf('Roof')}`); // the filter is still on
      await expect(why).toBeVisible();
      await expect(down).toBeDisabled();
      await dialog.getByLabel(t('app.gantt.dialog.duration.day')).fill('9');
      await dialog.getByRole('button', { name: t('app.save'), exact: true }).click();
      await expect(dialog).toBeHidden();
      const moved =
        run.language === 'de'
          ? '„Roof“ wurde geändert und dadurch auch 2 Aufgaben, im Moment nicht zu sehen.'
          : '“Roof” changed, and with it 2 tasks that aren’t shown at the moment.';
      await expect(said(page, moved)).toBeVisible();
    });
  });
}
