/**
 * Plan templates and copies (M12 spec §4.5, §4.6), in English on a desktop and in German on a phone: a first plan from
 * "Construction", changed and saved as a template; a plan from that one with another start, which keeps every distance;
 * a group copied and taken back with one undo; the plan copied, with nothing done in the copy; the template renamed and
 * deleted. An event's template asks for a time. Who may not make plans sees none of it.
 * The project `phone` runs only how the page and its dialogs fit there.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, addDays, asPerson, invite, mondayIn, PEOPLE, personFor } from './api';
import { dayField, dayOf, setDay } from './controls';
import { expect, test } from './fixtures';
import { pageOf, productWorkspace, RUNS, said, tagOf } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';

const PRODUCT = '/plugins/products/gantt';
const ZONE = 'Europe/Berlin';

interface Task {
  id: string;
  name: string;
  position: number;
  parent_id: string | null;
  group: boolean;
  start: string | null;
  end: string | null;
  percent: number;
}
interface Plan {
  id: string;
  unit: string;
  start: string;
  tasks: Task[];
  links: unknown[];
}
interface Template {
  id: string;
  name: string;
  built_in: boolean;
}

/** An organization without a country, so without public holidays: a plan is as long in one week as in another. */
async function organizationOf(alice: Api, name: string, language: Language) {
  const { id } = await alice.app<{ id: string }>('POST', '/organizations', { name });
  await alice.app('PATCH', '/organization', { time_zone: ZONE, language }, id);
  await alice.app('POST', '/products/products.gantt', { answers: {} }, id);
  const read = <T>(path: string) => alice.library<T>('GET', `${PRODUCT}${path}`, undefined, id);
  const workspace = await productWorkspace(alice, id, 'products.gantt');
  return {
    id,
    address: `/o/${id}/gantt`,
    plan: (plan: string) => read<Plan>(`/plans/${plan}`),
    templates: async () =>
      (await read<{ items: Template[] }>(`/plan-templates?workspace_id=${workspace}&language=${language}`)).items,
  };
}

const planIn = (page: Page) => new URL(page.url()).searchParams.get('plan') ?? '';

/** How many days after `from` each task begins and ends, in the plan's order: what two plans of one template share. */
function distances(plan: Plan, from: string): (string | number | null)[][] {
  const days = (moment: string | null) =>
    moment === null ? null : Math.round((Date.parse(moment.slice(0, 10)) - Date.parse(from)) / 86_400_000);
  return plan.tasks.map((task) => [task.name, days(task.start), days(task.end)]).sort();
}

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);
    const t = textsOf(run.language);
    const de = run.language === 'de';

    /** The product's pages are entries of the navigation, in their order; on a phone they may be behind "More". */
    async function entries(page: Page): Promise<string[]> {
      const nav = page.getByRole('navigation', { name: t('app.nav.label') });
      await expect(nav.getByText(t('products.gantt.page.home'), { exact: true })).toBeVisible();
      return nav.getByRole('link').allTextContents();
    }

    async function menu(page: Page, plan: string, entry: string): Promise<void> {
      await page.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: plan }) }).click();
      await page.getByRole('menuitem', { name: entry }).click();
    }

    test('a plan becomes a template, and a template a plan', async ({ page, browser }, info) => {
      test.skip(info.project.name === 'phone', 'Chromium runs the phone too');
      test.setTimeout(180_000);
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const org = await organizationOf(alice, `Templates ${tagOf(run.language, info)}`, run.language);
      const dialog = page.getByRole('dialog');
      const name = dialog.getByLabel(t('app.gantt.plans.name'));
      const heading = (plan: string) => page.getByRole('heading', { level: 1, name: plan, exact: true });
      const builtIn = async (id: string) => (await org.templates()).find((each) => each.id === id)?.name ?? '';
      const construction = await builtIn('construction');
      const [first, later] = [mondayIn(8), mondayIn(21)];

      // Without a plan, the list offers the templates. The chosen one's name is the plan's until another is typed.
      await page.goto(org.address);
      await page.getByRole('link', { name: t('app.gantt.templates.newFrom', { name: construction }) }).click();
      await expect(name).toHaveValue(construction);
      await expect(dialog.getByRole('radio', { checked: true })).toHaveAccessibleName(new RegExp(`^${construction}`));
      await name.fill('Haus Nord');
      await setDay(dayField(dialog, t('app.gantt.plan.form.start')), first);
      await dialog.getByRole('button', { name: t('app.gantt.plan.form.create') }).click();
      await expect(heading('Haus Nord')).toBeVisible();
      const house = planIn(page);
      expect((await org.plan(house)).tasks.length).toBeGreaterThan(40);

      // Changed: a task is longer, called otherwise and begun.
      await page.goto(`${org.address}?plan=${house}&view=list`);
      const before = await org.plan(house);
      const task = before.tasks.find((each) => !each.group && each.start !== each.end) as Task;
      await page.getByRole('button', { name: task.name, exact: true }).first().click();
      await name.fill('Baustrom und Bauwasser');
      await dialog.getByLabel(t('app.gantt.dialog.duration.day')).fill('17');
      await dialog.getByRole('button', { name: t('app.save') }).click();
      await expect(dialog).toBeHidden();

      // Saved as a template, and a new plan from that with another start: every distance is the same.
      await menu(page, 'Haus Nord', t('app.gantt.template.save'));
      await expect(name).toHaveValue('Haus Nord');
      await name.fill('Unser Haus');
      await dialog.getByLabel(t('app.gantt.plan.form.description')).fill('Wie wir bauen.');
      await dialog.getByRole('button', { name: t('app.save') }).click();
      await expect(dialog).toBeHidden();
      await expect(said(page, t('app.gantt.template.saved', { name: 'Unser Haus' }))).toBeVisible();

      expect(await entries(page)).toEqual(
        expect.arrayContaining([t('products.gantt.page.home'), t('products.gantt.page.templates')]),
      );
      await page
        .getByRole('navigation', { name: t('app.nav.label') })
        .getByRole('link', { name: t('products.gantt.page.templates') })
        .click();
      await expect(heading(t('products.gantt.page.templates'))).toBeVisible();
      await page.getByRole('link', { name: t('app.gantt.templates.newFrom', { name: 'Unser Haus' }) }).click();
      await expect(name).toHaveValue('Unser Haus');
      await name.fill('Haus Süd');
      await setDay(dayField(dialog, t('app.gantt.plan.form.start')), later);
      await dialog.getByRole('button', { name: t('app.gantt.plan.form.create') }).click();
      await expect(heading('Haus Süd')).toBeVisible();
      const south = await org.plan(planIn(page));
      const north = await org.plan(house);
      expect(north.tasks.some((each) => each.name === 'Baustrom und Bauwasser')).toBe(true);
      expect(distances(south, later)).toEqual(distances(north, first));
      expect(south.links).toHaveLength(north.links.length);

      // A group is copied with everything in it, stands right after the first, and has the focus; one undo takes it.
      const group = south.tasks.find((each) => each.group && each.parent_id === null) as Task;
      const inside = (plan: Plan, id: string): number =>
        plan.tasks.filter((each) => each.parent_id === id).reduce((sum, each) => sum + 1 + inside(plan, each.id), 0);
      const count = inside(south, group.id);
      await page.goto(`${org.address}?plan=${south.id}&view=list`);
      const row = page.getByRole('button', { name: group.name, exact: true });
      await row.click();
      // The plan calls its groups and tasks otherwise than we do, as its template does.
      const copy = de ? / duplizieren$/ : /^Duplicate /;
      await dialog.getByRole('button', { name: copy }).click();
      await expect(dialog).toHaveAccessibleName(copy);
      // Not now: the focus is back where it all began.
      await dialog.getByRole('button', { name: t('app.cancel') }).click();
      await expect(row).toBeFocused();
      await row.click();
      await dialog.getByRole('button', { name: copy }).click();
      await expect(name).toHaveValue(t('app.gantt.copy.name', { name: group.name }));
      await name.fill('Zweiter Abschnitt');
      await dialog.getByRole('button', { name: t('app.gantt.copy.submit'), exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText(`${de ? 'mit allem darin' : 'with everything in it'} (${count} `)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Zweiter Abschnitt', exact: true })).toBeFocused();
      const grown = await org.plan(south.id);
      expect(grown.tasks).toHaveLength(south.tasks.length + count + 1);
      const top = grown.tasks.filter((each) => each.parent_id === null).map((each) => each.name);
      expect(top.indexOf('Zweiter Abschnitt')).toBe(top.indexOf(group.name) + 1);
      await page
        .getByRole('button', { name: t('app.gantt.plan.undo'), exact: true })
        .first()
        .click();
      await expect.poll(async () => (await org.plan(south.id)).tasks.length).toBe(south.tasks.length);

      // From the chart it is the same, and there the copy's bar has the focus.
      await page.goto(`${org.address}?plan=${south.id}&view=chart&task=${group.id}`);
      // The chart's script comes after the dialog: until then the line that says what was copied has the focus.
      await expect(page.locator('os-gantt .b-gantt-task-wrap').first()).toBeVisible();
      await dialog.getByRole('button', { name: copy }).click();
      await name.fill('Dritter Abschnitt');
      await dialog.getByRole('button', { name: t('app.gantt.copy.submit'), exact: true }).click();
      await expect(dialog).toBeHidden();
      const third = (await org.plan(south.id)).tasks.find((each) => each.name === 'Dritter Abschnitt')?.id;
      await expect
        .poll(() =>
          page.evaluate(() => {
            const inside = document.querySelector('os-gantt')?.shadowRoot?.activeElement;
            return inside?.closest('[data-task-id]')?.getAttribute('data-task-id') ?? inside?.className ?? null;
          }),
        )
        .toBe(third);
      await page
        .getByRole('button', { name: t('app.gantt.plan.undo'), exact: true })
        .first()
        .click();
      await expect.poll(async () => (await org.plan(south.id)).tasks.length).toBe(south.tasks.length);

      // The plan is copied: the same start is filled in, and the copy opens and says what it is.
      await menu(page, 'Haus Süd', t('app.gantt.copy.plan'));
      await expect(name).toHaveValue(t('app.gantt.copy.name', { name: 'Haus Süd' }));
      expect(await dayOf(dayField(dialog, t('app.gantt.plan.form.start')))).toBe(later);
      await setDay(dayField(dialog, t('app.gantt.plan.form.start')), addDays(later, 7));
      await dialog.getByRole('button', { name: t('app.gantt.copy.plan') }).click();
      await expect(heading(t('app.gantt.copy.name', { name: 'Haus Süd' }))).toBeVisible();
      await expect(said(page, t('app.gantt.copy.made', { name: 'Haus Süd' }))).toBeVisible();
      const second = await org.plan(planIn(page));
      expect(distances(second, addDays(later, 7))).toEqual(distances(south, later));
      await expect(dialog).toBeHidden();

      // A member who may not make plans has the plan, but no way to a template or a copy.
      const bob = personFor('bob', info.retry);
      await invite(alice, org.id, bob);
      const theirs = await pageOf(browser, { ...run.use, timezoneId: ZONE }, bob, t);
      await theirs.goto(org.address);
      await expect(theirs.getByRole('link', { name: 'Haus Nord' })).toBeVisible();
      await expect(theirs.getByRole('link', { name: t('app.gantt.plans.new') })).toHaveCount(0);
      expect(await entries(theirs)).not.toContain(t('products.gantt.page.templates'));
      await theirs.goto(`${org.address}?plan=${house}&view=list`);
      await expect(theirs.getByRole('heading', { level: 1, name: 'Haus Nord' })).toBeVisible();
      await expect(
        theirs.getByRole('button', { name: t('app.gantt.plan.moreFor', { name: 'Haus Nord' }) }),
      ).toHaveCount(0);
      await theirs.goto(`${org.address}/templates`);
      await expect(theirs.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(theirs.getByRole('heading', { name: t('products.gantt.page.templates') })).toHaveCount(0);
      await theirs.context().close();

      // The template is renamed, and deleted after a question; the plans from it stay.
      await page.goto(`${org.address}/templates`);
      await page.getByRole('button', { name: t('app.editNamed', { name: 'Unser Haus' }) }).click();
      await name.fill('Einfamilienhaus');
      await dialog.getByRole('button', { name: t('app.save') }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: t('app.editNamed', { name: 'Einfamilienhaus' }) }).click();
      await dialog.getByRole('button', { name: t('app.gantt.templates.delete') }).click();
      await expect(dialog).toContainText(t('app.gantt.templates.deleteQuestion', { name: 'Einfamilienhaus' }));
      await dialog.getByRole('button', { name: t('app.gantt.plan.deleteYes') }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText(t('app.gantt.templates.empty'))).toBeVisible();
      expect((await org.templates()).every((each) => each.built_in)).toBe(true);
      expect((await org.plan(south.id)).tasks).toHaveLength(south.tasks.length);
    });

    test('an event’s template asks for a time too', async ({ page }, info) => {
      test.skip(info.project.name === 'phone', 'Chromium runs the phone too');
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const org = await organizationOf(alice, `Event ${tagOf(run.language, info)}`, run.language);
      const event = (await org.templates()).find((each) => each.id === 'event')?.name ?? '';
      await page.goto(`${org.address}?plan=new`);
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('radio', { name: new RegExp(`^${event}`) }).check();
      await expect(dialog.getByLabel(t('app.gantt.plans.name'))).toHaveValue(event);
      const start = dayField(dialog, t('app.gantt.plan.form.start'));
      expect(await dayOf(start)).toMatch(/T07:00$/);
      const day = mondayIn(3);
      await setDay(start, `${day}T06:30`);
      await dialog.getByRole('button', { name: t('app.gantt.plan.form.create') }).click();
      await expect(page.getByRole('heading', { level: 1, name: event })).toBeVisible();
      const plan = await org.plan(planIn(page));
      expect(plan.unit).toBe('time');
      const moment = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE, dateStyle: 'short', timeStyle: 'short' });
      expect(moment.format(new Date(plan.start))).toBe(`${day} 06:30`);
    });
  });
}

/** What is otherwise on a phone: the page is a list of rows over each other, a dialog has the whole screen. */
for (const language of ['en', 'de'] as const) {
  test.describe(`only on a phone, in ${language}`, () => {
    test.use({ locale: language === 'de' ? 'de-DE' : 'en-US' });
    const t = textsOf(language);

    test('Templates, New plan and a group’s dialog fit, each with its buttons in one line', async ({ page }, info) => {
      test.skip(info.project.name !== 'phone', 'a phone');
      await signIn(page, PEOPLE.alice, t);
      const alice = await asPerson(page);
      const org = await organizationOf(alice, `Phone ${tagOf(language, info)}`, language);
      const construction = (await org.templates()).find((each) => each.id === 'construction')?.name ?? '';
      const dialog = page.getByRole('dialog');
      const button = (name: string) => dialog.getByRole('button', { name, exact: true });
      /** Each of them whole on the screen, in one line of text. */
      const oneLine = async (buttons: Locator[], what: string) => {
        const width = page.viewportSize()?.width ?? 0;
        for (const each of buttons) {
          await expect(each, what).toBeInViewport({ ratio: 1 });
          const box = await each.boundingBox();
          expect(box?.height, `${what}: one line of text`).toBeLessThanOrEqual(48);
          expect((box?.x ?? 0) + (box?.width ?? 0), what).toBeLessThanOrEqual(width);
        }
        const tops = await Promise.all(buttons.map(async (each) => (await each.boundingBox())?.y));
        expect(new Set(tops).size, `${what}: beside each other`).toBe(1);
      };
      const noWider = async (what: string) =>
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          what,
        ).toBe(0);

      await page.goto(`${org.address}/templates`);
      const start = page.getByRole('link', { name: t('app.gantt.templates.newFrom', { name: construction }) });
      await expect(start).toBeVisible();
      await noWider('Templates');
      await start.tap();
      await expect(dialog.getByRole('radio', { checked: true })).toHaveAccessibleName(new RegExp(`^${construction}`));
      await oneLine([button(t('app.cancel')), button(t('app.gantt.plan.form.create'))], 'New plan');
      await noWider('New plan');
      await button(t('app.gantt.plan.form.create')).tap();
      await expect(page.getByRole('heading', { level: 1, name: construction })).toBeVisible();

      const plan = await org.plan(planIn(page));
      const group = plan.tasks.find((each) => each.group) as Task;
      // What the template calls a group is in their names, and seen where there is room.
      const [copy, remove] =
        language === 'de' ? ['Bauphase duplizieren', 'Bauphase löschen'] : ['Duplicate stage', 'Delete stage'];
      for (const width of [360, 320]) {
        await page.setViewportSize({ width, height: 740 });
        await page.goto(`${org.address}?plan=${plan.id}&view=list&task=${group.id}`);
        await expect(button(copy)).toHaveText(t('app.gantt.copy.submit'));
        await expect(button(remove)).toHaveText(t('app.gantt.plan.delete'));
        await oneLine([button(copy), button(remove)], `the group at ${width} px`);
        await oneLine([button(t('app.cancel')), button(t('app.save'))], `the group at ${width} px`);
      }
      await button(copy).tap();
      await expect(dialog).toHaveAccessibleName(copy);
      await oneLine([button(t('app.cancel')), button(t('app.gantt.copy.submit'))], 'the copy');
    });
  });
}
