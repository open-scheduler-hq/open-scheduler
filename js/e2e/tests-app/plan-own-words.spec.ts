/**
 * Part A2 of Gantt plans as one way through a plan (M12 spec §12, item 2), in English on a desktop and in German on a
 * phone: a plan from "Construction" gets fields, statuses, words and a marked period of its own, and a view that is
 * filtered, colored and shared; saved as a template, it is what the next plan begins with; and ten rows of a German
 * spreadsheet are pasted into that one and taken back at once. A colleague has both plans open and sees each step.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, asPerson, invite, mondayIn, PEOPLE, personFor } from './api';
import { choose, dayField, setDay } from './controls';
import { expect, test } from './fixtures';
import { germanOrganization, pageOf, productWorkspace, RUNS, said, type T, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PRODUCT = '/plugins/products/gantt';

interface Task {
  id: string;
  name: string;
  parent_id: string | null;
  group: boolean;
  start: string | null;
  status: string | null;
  progress: number;
  fields: Record<string, unknown>;
}
interface Plan {
  settings: {
    fields: { key: string; label: string; type: string }[];
    totals: Record<string, string>;
    statuses: { key: string; name: string; category: string }[];
    words: Record<string, string>;
  };
  tasks: Task[];
  links: unknown[];
  periods: { name: string }[];
  totals: Record<string, number>;
}

/** What is typed in each language: a plausible plan, and the words that it has for its tasks. */
const TYPED = {
  en: {
    ...{ plan: 'Mill Lane', template: 'Our houses', next: 'Orchard Road', period: 'Road closed', view: 'High risk' },
    ...{ area: 'Floor area', risk: 'Risk', low: 'Low', high: 'High', wait: 'Waiting for the city', checked: 'Checked' },
    ...{ task: 'work order', tasks: 'work orders', first: 'Survey the plot', second: 'Working drawings' },
    add: 'Add work order',
  },
  de: {
    ...{ plan: 'Mühlweg', template: 'Unsere Häuser', next: 'Am Obstgarten', period: 'Straße gesperrt' },
    ...{ area: 'Fläche', risk: 'Risiko', low: 'Niedrig', high: 'Hoch', wait: 'Wartet auf die Stadt' },
    ...{ task: 'Auftrag', tasks: 'Aufträge', first: 'Grundstück vermessen', second: 'Ausführungspläne zeichnen' },
    ...{ checked: 'Geprüft', view: 'Hohes Risiko', add: 'Auftrag hinzufügen' },
  },
} as const;

/** Ten rows as a spreadsheet in German gives them: its headings, two groups, its dates and its numbers. */
function spreadsheet(monday: string, area: string): string {
  const day = (n: number) => {
    const [year, month, date] = new Date(Date.parse(monday) + n * 86_400_000).toISOString().slice(0, 10).split('-');
    return `${date}.${month}.${year}`;
  };
  return [
    ['Vorgang', 'Anfang', 'Ende', area],
    ['Garten', '', '', ''],
    ['   Wege pflastern', day(0), day(4), '85,5'],
    ['   Rasen säen', day(7), day(8), '1.240,25'],
    ['   Hecke pflanzen', day(9), day(11), ''],
    ['Carport', '', '', ''],
    ['   Fundamente', day(14), day(16), '24'],
    ['   Stützen stellen', day(17), day(18), ''],
    ['   Dach decken', day(21), day(24), '36,75'],
    ['Zaun', day(28), day(32), ''],
    ['Briefkasten', day(33), day(33), ''],
  ]
    .map((cells) => `${cells.join('\t')}\r\n`)
    .join('');
}

/** Copies `text` as another program does, in a page of its own. */
async function copyElsewhere(page: Page, text: string): Promise<void> {
  const elsewhere = await page.context().newPage();
  await elsewhere.setContent('<p id="marked">copied</p>');
  await elsewhere.evaluate((plain) => {
    document.addEventListener('copy', (event) => {
      event.clipboardData?.setData('text/plain', plain);
      event.preventDefault();
    });
    getSelection()?.selectAllChildren(document.getElementById('marked') as HTMLElement);
  }, text);
  await elsewhere.keyboard.press('ControlOrMeta+c');
  await elsewhere.close();
  await page.bringToFront();
}

async function setUp(alice: Api, name: string, language: Language) {
  const organization = await germanOrganization(alice, name, language, 'Europe/Berlin');
  await alice.app('POST', '/products/products.gantt', { answers: {} }, organization);
  const workspace = await productWorkspace(alice, organization, 'products.gantt');
  const get = <Answer>(path: string) => alice.library<Answer>('GET', `${PRODUCT}${path}`, undefined, organization);
  return {
    organization,
    address: `/o/${organization}/gantt`,
    read: (id: string) => get<Plan>(`/plans/${id}`),
    construction: async () =>
      (
        await get<{ items: { id: string; name: string }[] }>(
          `/plan-templates?workspace_id=${workspace}&language=${language}`,
        )
      ).items.find(({ id }) => id === 'construction')?.name ?? '',
  };
}

const planIn = (page: Page) => new URL(page.url()).searchParams.get('plan') ?? '';
const named = (plan: Plan, name: string) => plan.tasks.find((task) => task.name === name);

/** A plan's page as its reader uses it: with the chart on a desktop, with the list on a phone. */
function planPage(page: Page, t: T, phone: boolean) {
  const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
  const button = (key: string, scope: Page | Locator = page) =>
    scope.getByRole('button', { name: t(key), exact: true });
  return {
    dialog,
    button,
    row: (name: string) =>
      phone
        ? page.locator('tr[data-row]').filter({ has: page.getByRole('button', { name, exact: true }) })
        : page.locator('os-gantt .b-grid-sub-grid-locked .b-grid-row').filter({ hasText: name }),
    /** An entry of the plan's "More". */
    more: async (plan: string, entry: string) => {
      await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: plan }), exact: true }).click();
      await page.getByRole('menuitem', { name: entry, exact: true }).click();
    },
    /** An entry of "View", whatever it is called at the moment. */
    view: async (role: 'menuitem' | 'menuitemradio', name: string | RegExp) => {
      await page.getByRole('button', { name: new RegExp(`^${t('app.gantt.view.named', { name: '' })}`) }).click();
      await page.getByRole('menu').getByRole(role, { name }).click();
      await expect(page.getByRole('menu')).toHaveCount(0);
    },
  };
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);
    const t = textsOf(run.language);
    const phone = run.use.isMobile;
    const own = TYPED[run.language];

    test('a plan becomes the organization’s own way to build, and the next one begins with it', async ({
      page,
      browser,
    }, info) => {
      test.setTimeout(240_000);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const org = await setUp(alice, `Own words ${tagOf(run.language, info)}`, run.language);
      const on = planPage(page, t, phone);
      const title = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
      const anyDialog = page.getByRole('dialog');

      // From "Construction", with a date of one's own.
      await page.goto(`${org.address}?plan=new`);
      await anyDialog.getByRole('radio', { name: new RegExp(`^${await org.construction()}`) }).check();
      await anyDialog.getByLabel(t('app.gantt.plans.name')).fill(own.plan);
      await setDay(dayField(anyDialog, t('app.gantt.plan.form.start')), mondayIn(4));
      await on.button('app.gantt.plan.form.create', anyDialog).click();
      await expect(title(own.plan)).toBeVisible();
      const first = planIn(page);
      const before = await org.read(first);

      // A colleague who may only look has it open from here on.
      const bob = personFor('bob', info.retry);
      await invite(alice, org.organization, bob);
      const theirs = await pageOf(browser, run.use, bob, t);
      const beside = planPage(theirs, t, phone);
      await theirs.goto(`${org.address}?plan=${first}`);
      await expect(beside.row(own.first)).toBeVisible();

      // Fields, statuses and words: three parts of one dialog, one change.
      const settings = on.dialog(t('app.gantt.settings.title'));
      const part = (name: string) =>
        settings.getByRole('tab', { name: t(`app.gantt.settings.${name}`), exact: true }).click();
      await on.more(own.plan, t('app.gantt.settings.title'));
      const field = async (label: string, type: string) => {
        await on.button('app.fieldDefs.add', settings).click();
        const row = settings.getByRole('group', { name: /^(Field|Feld) \d+$/ }).last();
        await row.getByLabel(t('app.fieldDefs.label'), { exact: true }).fill(label);
        await choose(row.getByLabel(t('app.fieldDefs.type'), { exact: true }), t(`app.fieldType.${type}`));
        return row;
      };
      // "Total in phases": the template has words of its own already.
      const total = (await field(own.area, 'number')).getByLabel(
        new RegExp(`^${t('app.gantt.total', { groups: '' })}`),
      );
      await choose(total, t('app.gantt.total.kind.sum'));
      const risk = await field(own.risk, 'select');
      await risk.getByLabel(t('app.fieldDefs.options'), { exact: true }).fill(`low = ${own.low}\nhigh = ${own.high}`);
      await part('statuses');
      for (const name of [own.wait, own.checked]) {
        await on.button('app.gantt.settings.status.add', settings).click();
        await settings.getByLabel(t('app.gantt.plans.name'), { exact: true }).last().fill(name);
      }
      await part('words');
      const word = (of: string) =>
        settings.getByLabel(t('app.gantt.settings.words.for', { word: t(`app.gantt.word.${of}`) }), { exact: true });
      await word('task').fill(own.task);
      await word('tasks').fill(own.tasks);
      await on.button('app.save', settings).click();
      await expect(settings).toBeHidden();
      await expect(said(page, t('app.gantt.settings.saved'))).toBeVisible();
      await expect(page.getByRole('link', { name: own.add, exact: true })).toBeVisible();

      // Used on two tasks; the colleague's plan says what the floor area comes to.
      const key = (plan: Plan, label: string) => plan.settings.fields.find((each) => each.label === label)?.key ?? '';
      for (const [name, number] of [
        [own.first, '85.5'],
        [own.second, '240'],
      ] as const) {
        const { id } = named(before, name) as Task;
        await page.goto(`${org.address}?plan=${first}&task=${id}`);
        await anyDialog.getByLabel(own.area, { exact: true }).fill(number);
        await choose(anyDialog.getByLabel(own.risk, { exact: true }), own.high);
        await choose(anyDialog.getByLabel(t('app.gantt.dialog.status'), { exact: true }), own.wait);
        await on.button('app.save', anyDialog).click();
        await expect(anyDialog).toBeHidden();
      }
      const sum = `${own.area}: ${run.language === 'de' ? '325,5' : '325.5'}`;
      // What has no room in the title's line is behind its "+2", which a phone has too.
      const facts = async (who: Page) => {
        const rest = who.getByRole('button', { name: /^(Show \d+ more|\d+ weitere anzeigen)$/ });
        if (await rest.isVisible()) await rest.click();
        await expect(who.getByText(sum).last()).toBeVisible();
        await who.keyboard.press('Escape');
      };
      await expect.poll(async () => (await org.read(first)).totals[key(await org.read(first), own.area)]).toBe(325.5);
      await facts(theirs);

      // A marked period.
      await on.more(own.plan, t('gantt.periods'));
      await on.button('app.gantt.periods.add', anyDialog).click();
      await anyDialog.getByLabel(t('app.gantt.plans.name')).fill(own.period);
      await setDay(dayField(anyDialog, t('app.gantt.periods.from')), mondayIn(5));
      await setDay(dayField(anyDialog, t('app.gantt.periods.to')), mondayIn(6));
      await on.button('app.gantt.task.addIt', anyDialog).click();
      await expect(anyDialog.getByText(own.period).first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(anyDialog).toBeHidden();
      await expect(
        phone ? theirs.locator('main [data-periods]') : theirs.locator('os-gantt .osg-period-name'),
      ).toContainText(own.period);

      // What is risky, in colors, for everybody.
      await page.getByRole('button', { name: t('app.gantt.filter.title'), exact: true }).click();
      const filter = on.dialog(t('app.gantt.filter.title'));
      await on.button('app.gantt.filter.add', filter).click();
      await choose(filter.getByLabel(t('app.gantt.filter.column'), { exact: true }), own.risk);
      await filter.getByRole('combobox', { name: t('app.gantt.filter.value'), exact: true }).click();
      await page.getByRole('option', { name: own.high, exact: true }).click();
      await page.keyboard.press('Escape');
      if (phone) await on.button('app.gantt.filter.show', filter).click();
      else await page.keyboard.press('Escape');
      await expect(filter).toBeHidden();
      await expect(on.row(own.second)).toBeVisible();
      const built = before.tasks.filter((task) => task.parent_id === null).at(-1)?.name ?? '';
      await expect(on.row(built)).toHaveCount(0);
      await on.view('menuitem', t('app.gantt.view.color'));
      const colors = on.dialog(t('app.gantt.view.color.title'));
      await colors.getByRole('radio', { name: own.risk, exact: true }).check();
      await on.button('app.gantt.view.apply', colors).click();
      await on.view('menuitem', t('app.gantt.view.saveAs'));
      const saving = on.dialog(t('app.gantt.view.saveAs.title'));
      await saving.getByLabel(t('app.gantt.plans.name')).fill(own.view);
      await saving.getByRole('checkbox', { name: t('app.gantt.view.share') }).check();
      await on.button('app.save', saving).click();
      await expect(said(page, t('app.gantt.view.saved', { name: own.view }))).toBeVisible();
      await beside.view('menuitemradio', new RegExp(`^${own.view}`));
      await expect(beside.row(own.first)).toBeVisible();
      await expect(beside.row(built)).toHaveCount(0);
      await expect(theirs.getByRole('list', { name: t('app.gantt.view.legend') }).getByRole('listitem')).toContainText([
        own.high,
      ]);

      // Saved as a template; the next plan begins with all of it, and with nothing done.
      await on.more(own.plan, t('app.gantt.template.save'));
      const template = on.dialog(t('app.gantt.template.save'));
      await template.getByLabel(t('app.gantt.plans.name')).fill(own.template);
      await on.button('app.save', template).click();
      await expect(said(page, t('app.gantt.template.saved', { name: own.template }))).toBeVisible();
      await page.goto(`${org.address}/templates`);
      await page.getByRole('link', { name: t('app.gantt.templates.newFrom', { name: own.template }) }).click();
      await anyDialog.getByLabel(t('app.gantt.plans.name')).fill(own.next);
      await setDay(dayField(anyDialog, t('app.gantt.plan.form.start')), mondayIn(12));
      await on.button('app.gantt.plan.form.create', anyDialog).click();
      await expect(title(own.next)).toBeVisible();
      const second = planIn(page);
      const [from, made] = [await org.read(first), await org.read(second)];
      expect(made.settings).toEqual(from.settings);
      expect(made.settings.words).toMatchObject({ task: own.task, tasks: own.tasks });
      expect(made.settings.statuses.map(({ name }) => name)).toEqual(expect.arrayContaining([own.wait, own.checked]));
      expect(made.settings.totals[key(made, own.area)]).toBe('sum');
      expect(made.periods.map(({ name }) => name)).toEqual([own.period]);
      expect(made.links).toHaveLength(from.links.length);
      expect(made.tasks).toHaveLength(from.tasks.length);
      expect(named(made, own.first)?.fields).toEqual(named(from, own.first)?.fields);
      const todo = made.settings.statuses.find(({ category }) => category === 'todo')?.key;
      const leaves = made.tasks.filter((task) => !task.group);
      expect(leaves.every(({ status, progress }) => status === todo && progress === 0)).toBe(true);
      await on.view('menuitemradio', new RegExp(`^${own.view}`));
      await expect(on.row(built)).toHaveCount(0);
      await on.view('menuitemradio', t('app.gantt.view.all', { tasks: own.tasks }));

      // Ten rows of a German spreadsheet, with the colleague in the plan; one undo takes them all back.
      await theirs.goto(`${org.address}?plan=${second}&view=list`);
      const rows = theirs.locator('tr[data-row]');
      await expect(rows).toHaveCount(made.tasks.length);
      const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
      await copyElsewhere(page, spreadsheet(mondayIn(30), own.area));
      const pasting = on.dialog(capital(t('app.gantt.paste.title', { tasks: own.tasks })));
      if (phone) {
        await on.more(own.next, capital(t('app.gantt.paste.open', { tasks: own.tasks })));
        await page.getByRole('textbox', { name: t('app.gantt.paste.field') }).focus();
      } else {
        await on.row(own.first).locator('[data-column="osg-number"]').click();
      }
      await page.keyboard.press('ControlOrMeta+v');
      const send = anyDialog.getByRole('button', {
        name: run.language === 'de' ? `10 ${own.tasks} hinzufügen` : `Add 10 ${own.tasks}`,
      });
      await send.click();
      await expect(pasting).toBeHidden();
      const pasted = said(page, run.language === 'de' ? `10 ${own.tasks} hinzugefügt.` : `Added 10 ${own.tasks}.`);
      await expect(pasted).toBeVisible();
      await expect(rows).toHaveCount(made.tasks.length + 10);
      const grown = await org.read(second);
      const lawn = named(grown, 'Rasen säen');
      expect(lawn?.parent_id).toBe(named(grown, 'Garten')?.id);
      expect(lawn?.start).toBe(new Date(Date.parse(mondayIn(30)) + 7 * 86_400_000).toISOString().slice(0, 10));
      expect(lawn?.fields).toEqual({ [key(grown, own.area)]: 1240.25 });
      await page
        .locator('.MuiAlert-root')
        .filter({ has: pasted.or(page.getByText(/\b10 /)) })
        .getByRole('button', { name: t('app.gantt.plan.undo'), exact: true })
        .click();
      await expect(rows).toHaveCount(made.tasks.length);
      expect((await org.read(second)).tasks.map(({ id }) => id).sort()).toEqual(made.tasks.map(({ id }) => id).sort());
      await theirs.context().close();
    });
  });
}
