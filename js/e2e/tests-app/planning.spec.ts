/**
 * Resource planning (M10 spec §7; §1.4 items 2 and 5; §12), each in an organization of its own in Germany, once in
 * English on a desktop and once in German on a phone (the plan's zone is Berlin's, the browser's UTC). The first also
 * in German on a desktop, where the days are typed into the pickers in the German order (M11 plan).
 *
 * From an empty organization: the admin adds Planning through its wizard (teams, hours a day, a first project) and
 * three people; a planner, who has Planning's Planner role and is no admin, adds a client in Settings and a project of
 * it with a 200-hour budget on Projects; on the Schedule adds an open role and allocates two people and the open role
 * by drawing on their rows (in German, drawing one day and typing the last in Planning's dialog); swaps a person into
 * the open role, which takes her over 100 %, in red on her row's utilization strip; reads the project's planned hours
 * against its budget on its page, and the over-100 % cell in the Reports' heatmap. The API agrees: the allocation
 * moved, the budget's balance, the planned hours; the planner can't delete a project or add a plan.
 *
 * Later, in an organization with Leave, people in two teams and an approved vacation: the admin adds Planning from
 * Admin → Products, whose wizard opens the Schedule. The people are on it, by team, and the vacation is on the
 * person's row, away on the strip, and takes its days off their available hours. The header's product switcher, which
 * a one-product organization hasn't (first-run.spec.ts), goes from Planning to Leave.
 *
 * The weeks used are the first from next week on with five working days, so neither the day the test runs nor a
 * public holiday changes the hours.
 */
import type { Locator, Page } from '@playwright/test';
import { type Api, addDays, every, invite, mondayIn, PEOPLE, type Person, person, signedIn } from './api';
import { choose, expectDay, expectNoWords, setDay } from './controls';
import { expect, test } from './fixtures';
import { productSwitcher } from './products';
import { signIn } from './session';
import { type Language, textsOf } from './texts';
import { barOf, dayCell, drawDays, row, treeRows } from './timeline';

type T = ReturnType<typeof textsOf>;

const ZONE = 'Europe/Berlin';
const PLANNING = 'products.planning';

/** What the test names, the server's texts it reads, and the messages with a plural, which `textsOf` doesn't fill. */
const WORDS = {
  en: {
    product: 'Resource planning',
    leave: 'Leave',
    teams: ['Engineering', 'Design', 'Data'],
    hoursLabel: 'Hours of a working day',
    teamsLabel: 'Teams',
    firstLabel: 'First project',
    first: 'Internal',
    client: 'Northwind',
    project: 'Website relaunch',
    role: 'Frontend developer',
    pages: { home: 'Schedule', projects: 'Projects', reports: 'Reports', settings: 'Settings' },
    moves: (name: string) => `1 allocation moves to ${name}.`,
    took: (name: string, role: string) => `${name} took over 1 allocation of ${role}.`,
    over: 'Over 100%',
    vacation: 'Vacation',
  },
  de: {
    product: 'Ressourcenplanung',
    leave: 'Urlaub',
    teams: ['Entwicklung', 'Design', 'Daten'],
    hoursLabel: 'Stunden eines Arbeitstags',
    teamsLabel: 'Teams',
    firstLabel: 'Erstes Projekt',
    first: 'Intern',
    client: 'Nordwind',
    project: 'Website-Relaunch',
    role: 'Frontend-Entwicklung',
    pages: { home: 'Einsatzplan', projects: 'Projekte', reports: 'Berichte', settings: 'Einstellungen' },
    moves: (name: string) => `1 Zuteilung geht an ${name}.`,
    took: (name: string, role: string) => `${name} hat 1 Zuteilung von ${role} übernommen.`,
    over: 'Über 100 %',
    vacation: 'Urlaub',
  },
} as const;

/**
 * The engine's words, which Planning's pages never say (M10 spec §9), in their text nor in what labels and names
 * their parts (`aria-label`, `title`, `placeholder`, `alt`): they speak of plans, people, open roles, projects,
 * clients and allocations, which are planned, not booked. The product's own name is no such word.
 */
const ENGINE = /workspace|resource(?! planning)|booking|booked|arbeitsbereich|ressource(?!nplanung)|buchung|gebucht/i;
async function speaksPlanning(page: Page): Promise<void> {
  await expectNoWords(page, ENGINE);
  // The elements draw in shadow roots: every element of the page's main part and of a dialog over it, inside them too.
  const labels = await page.locator('main, [role="dialog"]').evaluateAll((elements) => {
    const found: string[] = [];
    const walk = (root: Element | ShadowRoot) => {
      for (const each of root.querySelectorAll('*')) {
        if (each.shadowRoot) walk(each.shadowRoot);
        for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
          const value = each.getAttribute(name);
          if (value) found.push(value);
        }
      }
    };
    elements.forEach(walk);
    return found;
  });
  expect(labels.filter((label) => ENGINE.test(label))).toEqual([]);
}

/** A message with its `{name}` and `{name, number}` placeholders filled, which `textsOf` leaves as they are. */
function filled(message: string, values: Record<string, string | number>): string {
  return message.replace(/\{(\w+)(?:, number)?\}/g, (all, name: string) =>
    name in values ? String(values[name]) : all,
  );
}

/** A status line that says `text`. */
const said = (scope: Page | Locator, text: string) => scope.getByRole('status').filter({ hasText: text });

/** The first instant of `day` in `zone`, as an ISO string. */
function startOfDay(day: string, zone: string): string {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(guess));
  const part = (type: string) => parts.find((found) => found.type === type)?.value ?? '00';
  const local = Date.parse(`${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:00Z`);
  return new Date(guess - (local - guess)).toISOString();
}

/** The first Monday from next week on whose week has five working days in `calendar` (no public holiday in it). */
async function workingMonday(api: Api, organization: string, calendar: string): Promise<string> {
  for (let week = 1; week < 30; week += 1) {
    const monday = mondayIn(week);
    const { working } = await api.library<{ working: { start: string }[] }>(
      'GET',
      `/calendars/${calendar}/working-time?from=${startOfDay(monday, ZONE)}&to=${startOfDay(addDays(monday, 7), ZONE)}`,
      undefined,
      organization,
    );
    const days = new Set(
      working.map((interval) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(interval.start))),
    );
    if (days.size === 5) return monday;
  }
  throw new Error('no week without a public holiday');
}

/** A new organization in Germany, in `language`, with Berlin's zone. */
async function organizationOf(alice: Api, name: string, language: Language): Promise<string> {
  const { id } = await alice.app<{ id: string }>('POST', '/organizations', { name });
  await alice.app('PATCH', '/organization', { country: 'DE', region: 'BY', time_zone: ZONE, language }, id);
  return id;
}

/** Admin → Products → the product's card → Add: its wizard, which `fill` answers, then Add; the product opens. */
async function addThroughWizard(
  page: Page,
  t: T,
  organization: string,
  words: (typeof WORDS)[Language],
  fill: (wizard: Locator) => Promise<void>,
): Promise<void> {
  await page.goto(`/o/${organization}/admin/products`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('app.products.title'));
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 2, name: words.product, exact: true }) });
  await card.getByRole('button', { name: t('app.products.add'), exact: true }).click();
  const wizard = page.getByRole('dialog').getByRole('form', { name: words.product });
  await expect(wizard.getByLabel(words.teamsLabel, { exact: true })).toBeVisible();
  await fill(wizard);
  await wizard.getByRole('button', { name: t('app.products.add'), exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${organization}/planning$`), { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(words.pages.home);
}

interface PlanState {
  workspace: { id: string };
  prototype_id: string;
  clients: { id: string; name: string }[];
  projects: {
    booking_type_id: string;
    name: string;
    client_id: string | null;
    status: string;
    budget: { quota_id: string; hours: number | null } | null;
  }[];
  roles: { id: string; name: string; capacity: number }[];
}

interface Allocation {
  id: string;
  booking_type_id: string;
  start: string;
  end: string;
  resources: { resource_id: string; amount: number | null }[];
}

/** The roles of Planning in `organization` by key (`planner`, `planner:organization`). */
async function plannerRoles(alice: Api, organization: string): Promise<string[]> {
  const roles = await every<{ id: string; external_id: string | null }>(alice, '/roles?limit=100', organization);
  return ['planner', 'planner:organization'].map((key) => {
    const found = roles.find((role) => role.external_id === `product:${PLANNING}:${key}`);
    if (!found) throw new Error(`no role ${key}`);
    return found.id;
  });
}

/**
 * Draws on `who`'s row from `first` to `last` until Planning's dialog opens (the timeline may still be reading when
 * the first drawing ends); `typed`: only `first` is drawn, and `last` typed in the dialog.
 */
async function drawAllocation(page: Page, t: T, who: string, first: string, last: string, typed: boolean) {
  const dialog = page.getByRole('dialog', { name: t('app.planning.allocate.title') });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      // The row in the middle of the window: on a phone the open roles and the teams above it push it below the fold,
      // and one that is on screen already may stand under the header or the bar.
      await (await row(page, who)).evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await drawDays(page, who, first, typed ? first : last);
    }
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expectDay(dialog.getByLabel(t('app.planning.allocate.first'), { exact: true }), first);
  const lastDay = dialog.getByLabel(t('app.planning.allocate.last'), { exact: true });
  if (typed) await setDay(lastDay, last);
  await expectDay(lastDay, last);
  return dialog;
}

const RUNS = [
  {
    title: 'in English on a desktop',
    language: 'en',
    phone: false,
    use: { locale: 'en-US', viewport: { width: 1400, height: 800 }, hasTouch: false, isMobile: false },
  },
  {
    title: 'in German on a phone',
    language: 'de',
    phone: true,
    use: { locale: 'de-DE', viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true },
  },
  {
    title: 'in German on a desktop',
    language: 'de',
    phone: false,
    use: { locale: 'de-DE', viewport: { width: 1400, height: 800 }, hasTouch: false, isMobile: false },
  },
] as const;

for (const run of RUNS) {
  test.describe(run.title, () => {
    test.use(run.use);

    test('Planning: a planner, no admin, plans a budgeted project, swaps in an open role, goes over 100 %', async ({
      page,
    }, info) => {
      // The desktop's runs are Chromium's; WebKit runs the phone (mobile-safari).
      test.skip(!run.phone && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const language: Language = run.language;
      const t = textsOf(language);
      const words = WORDS[language];
      const typed = language === 'de';
      const device = run.phone ? 'phone' : 'desktop';
      const tag = `${language}-${device}-${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      const alice = await signedIn(PEOPLE.alice);
      const organization = await organizationOf(alice, `Planning ${tag}`, language);
      const library = <R>(method: string, path: string, body?: unknown) =>
        alice.library<R>(method, path, body, organization);
      const base = `/o/${organization}/planning`;
      const heading = page.getByRole('heading', { level: 1 });
      const hours = (value: number) => t('app.planning.shared.hours').replace('{hours, number}', String(value));

      // The admin adds Planning through its wizard: three teams and a first project; the plan's day is the location's.
      await signIn(page, PEOPLE.alice, t);
      await addThroughWizard(page, t, organization, words, async (wizard) => {
        await wizard.getByLabel(words.teamsLabel, { exact: true }).fill(words.teams.join('\n'));
        await wizard.getByLabel(words.firstLabel, { exact: true }).fill(words.first);
      });
      expect((await library<{ hours_per_day: number }>('GET', '/plugins/products/planning')).hours_per_day).toBe(8);
      const plan = await library<PlanState>('GET', '/plugins/products/planning');
      expect(plan.projects.map((project) => [project.name, project.status, project.budget])).toEqual([
        [words.first, 'active', null],
      ]);

      // Three people, two of them in the first team, by the API (People's import has its own test).
      const locations = await library<{ items: { id: string }[] }>('GET', '/plugins/products/locations');
      const add = (name: string, team: string) =>
        library<{ id: string; calendar_id: string }>('POST', '/plugins/products/people', {
          name,
          fields: { team, location: locations.items[0]?.id, joined: '2020-01-01' },
        });
      const [engineering = '', design = ''] = words.teams;
      const ada = await add('Ada', engineering);
      const ben = await add('Ben', engineering);
      await add('Cleo', design);
      const monday = await workingMonday(alice, organization, ada.calendar_id);
      const [tuesday, wednesday, friday] = [addDays(monday, 1), addDays(monday, 2), addDays(monday, 4)];

      // The planner: Planning's Planner role in the plan and in the organization, no admin.
      const planner: Person = person(`Pia-${tag}`);
      const plannerId = await invite(alice, organization, planner);
      for (const [roleId, scope] of (await plannerRoles(alice, organization)).map(
        (id, index) => [id, index === 0 ? plan.workspace.id : null] as const,
      )) {
        await library('POST', '/role-assignments', {
          role_id: roleId,
          principal: { kind: 'user', id: plannerId },
          workspace_id: scope,
        });
      }
      await page.context().clearCookies();
      await signIn(page, planner, t);

      // A client in Settings.
      await page.goto(`${base}/settings`);
      await expect(heading).toHaveText(words.pages.settings);
      const clients = page.getByRole('region', { name: t('app.planning.settings.clients'), exact: true });
      await clients.getByRole('button', { name: t('app.planning.settings.addClient'), exact: true }).click();
      const addClient = page.getByRole('dialog', { name: t('app.planning.settings.addClient') });
      await addClient.getByLabel(t('app.planning.settings.name'), { exact: true }).fill(words.client);
      await addClient.getByRole('button', { name: t('app.planning.settings.addButton'), exact: true }).click();
      await expect(said(clients, t('app.planning.settings.added', { name: words.client }))).toBeVisible();
      await speaksPlanning(page);

      // A project of the client with a 200-hour budget, in a dialog over Projects.
      await page.goto(`${base}/projects`);
      await expect(heading).toHaveText(words.pages.projects);
      await page.getByRole('link', { name: t('app.planning.projects.new'), exact: true }).click();
      await expect(page).toHaveURL(/[?&]project=new/);
      const form = page.getByRole('dialog', { name: t('app.planning.projects.new') });
      await form.getByLabel(t('app.planning.project.form.name'), { exact: true }).fill(words.project);
      await choose(form.getByLabel(t('app.planning.shared.client'), { exact: true }), words.client);
      await form.getByLabel(t('app.planning.project.form.budget'), { exact: true }).fill('200');
      await speaksPlanning(page);
      await form.getByRole('button', { name: t('app.planning.project.form.create'), exact: true }).click();
      await expect(said(page, t('app.planning.project.form.added', { name: words.project }))).toBeVisible();
      await expect(page.getByRole('link', { name: words.project, exact: true })).toBeFocused();
      let state = await library<PlanState>('GET', '/plugins/products/planning');
      const client = state.clients.find((found) => found.name === words.client);
      const project = state.projects.find((found) => found.name === words.project);
      expect(project?.client_id).toBe(client?.id);
      expect(project?.status).toBe('active');
      expect(project?.budget?.hours).toBe(200);
      const projectId = project?.booking_type_id ?? '';
      const quotaId = project?.budget?.quota_id ?? '';
      const type = await library<{ kind: string; category: string | null }>('GET', `/booking-types/${projectId}`);
      expect([type.kind, type.category]).toEqual(['project', words.client]);
      await page.getByRole('link', { name: t('app.planning.project.form.open') }).click();
      await expect(page).toHaveURL(new RegExp(`[?&]project=${projectId}`));
      await expect(page.getByRole('heading', { level: 2, name: words.project, exact: true })).toBeVisible();
      await speaksPlanning(page);

      // An open role on the Schedule, below the timeline.
      await page.goto(`${base}?scale=week&date=${monday}`);
      await expect(heading).toHaveText(words.pages.home);
      const roles = page.getByRole('region', { name: t('app.planning.shared.openRoles'), exact: true });
      await expect(roles).toContainText(filled(t('app.planning.roles.hours'), { hours: 8 }));
      await roles.getByRole('button', { name: t('app.planning.roles.add'), exact: true }).click();
      const addRole = page.getByRole('dialog', { name: t('app.planning.roles.add') });
      await addRole.getByLabel(t('app.planning.roles.name'), { exact: true }).fill(words.role);
      await addRole.getByRole('button', { name: t('app.planning.roles.addButton'), exact: true }).click();
      await expect(said(roles, t('app.planning.roles.added', { name: words.role }))).toBeVisible();
      await expect(treeRows(page).filter({ hasText: words.role })).toHaveCount(1);
      state = await library<PlanState>('GET', '/plugins/products/planning');
      const roleId = state.roles.find((found) => found.name === words.role)?.id ?? '';
      expect(roleId).not.toBe('');

      // The open roles, then the people by team.
      await expect(treeRows(page)).toHaveText([
        t('app.planning.shared.openRoles'),
        words.role,
        engineering,
        'Ada',
        'Ben',
        design,
        'Cleo',
      ]);
      await speaksPlanning(page);

      // Ada at 6 hours a day all week: the budget counts 30 h of the 200.
      let dialog = await drawAllocation(page, t, 'Ada', monday, friday, typed);
      await choose(dialog.getByLabel(t('app.planning.shared.project'), { exact: true }), words.project);
      await dialog.getByLabel(t('app.planning.allocate.unit.hours'), { exact: true }).fill('6');
      await expect(dialog.locator('.planning-check')).toContainText(
        filled(t('app.planning.allocate.countedLeft'), { hours: 30, left: 170 }),
      );
      await speaksPlanning(page);
      if (!run.phone) {
        // With what the check says, all of the form stands in the window of 1400 × 800: nothing in it scrolls.
        const body = dialog.locator('.dialog-body');
        expect(await body.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
        await expect(
          dialog.getByRole('button', { name: t('app.planning.allocate.submit'), exact: true }),
        ).toBeInViewport({ ratio: 1 });
      }
      await dialog.getByRole('button', { name: t('app.planning.allocate.submit'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(said(page, t('app.planning.schedule.saved', { name: 'Ada', project: words.project }))).toBeVisible();
      const strip = async (who: string, day: string) =>
        (await row(page, who)).locator(`.os-utilization .os-u[data-start="${day}"]`);
      await expect(await strip('Ada', tuesday)).toHaveClass(/os-u-calm/);

      // Ben at 50 % from Monday to Wednesday: 4 hours a day.
      dialog = await drawAllocation(page, t, 'Ben', monday, wednesday, typed);
      await choose(dialog.getByLabel(t('app.planning.shared.project'), { exact: true }), words.project);
      await dialog.getByRole('button', { name: t('app.planning.allocate.in.percent'), exact: true }).click();
      await dialog.getByLabel(t('app.planning.allocate.unit.percent'), { exact: true }).fill('50');
      await expect(dialog).toContainText(filled(t('app.planning.allocate.asHours'), { hours: 4 }));
      await expect(dialog.locator('.planning-check')).toContainText(
        filled(t('app.planning.allocate.countedLeft'), { hours: 12, left: 158 }),
      );
      await dialog.getByRole('button', { name: t('app.planning.allocate.submit'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(said(page, t('app.planning.schedule.saved', { name: 'Ben', project: words.project }))).toBeVisible();

      // The open role at 4 hours a day all week.
      dialog = await drawAllocation(page, t, words.role, monday, friday, typed);
      await expect(dialog).toContainText(filled(t('app.planning.allocate.forRole'), { name: words.role, capacity: 8 }));
      await choose(dialog.getByLabel(t('app.planning.shared.project'), { exact: true }), words.project);
      await dialog.getByLabel(t('app.planning.allocate.unit.hours'), { exact: true }).fill('4');
      await expect(dialog.locator('.planning-check')).toContainText(
        filled(t('app.planning.allocate.countedLeft'), { hours: 20, left: 138 }),
      );
      await dialog.getByRole('button', { name: t('app.planning.allocate.submit'), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(
        said(page, t('app.planning.schedule.saved', { name: words.role, project: words.project })),
      ).toBeVisible();
      const week = `from=${startOfDay(monday, ZONE)}&to=${startOfDay(addDays(monday, 7), ZONE)}`;
      const allocations = async () =>
        (await library<{ items: Allocation[] }>('GET', `/bookings?workspace_id=${plan.workspace.id}&${week}`)).items;
      const before = await allocations();
      const ofRole = before.filter((found) => found.resources.some((one) => one.resource_id === roleId));
      expect(ofRole).toHaveLength(1);

      // Ada swapped into the open role: the dry run says what moves and that she goes over 100 %.
      const roleItem = roles.getByRole('listitem').filter({ hasText: words.role });
      await roleItem.getByRole('button', { name: t('app.planning.roles.swap'), exact: true }).click();
      const swap = page.getByRole('dialog', { name: t('app.planning.swap.title', { name: words.role }) });
      await choose(swap.getByLabel(t('app.planning.shared.person'), { exact: true }), 'Ada');
      const lines = swap.locator('.planning-check');
      await expect(lines).toContainText(words.moves('Ada'));
      await expect(lines).toContainText(words.over);
      await speaksPlanning(page);
      await swap.getByRole('button', { name: t('app.planning.swap.submit'), exact: true }).click();
      await expect(swap).toHaveCount(0);
      await expect(said(roles, words.took('Ada', words.role))).toBeVisible();

      // Ada's strip is red, over 100 %, every day of the week; Ben's isn't.
      for (const day of [monday, tuesday, friday]) {
        const cell = await strip('Ada', day);
        await expect(cell).toHaveClass(/os-u-over/);
        await expect(cell).toHaveAttribute('data-ratio', '1.25');
        await expect(cell).toHaveCSS('background-color', 'rgb(198, 40, 40)');
      }
      await expect(await strip('Ben', monday)).toHaveClass(/os-u-calm/);
      await speaksPlanning(page);

      // The API: the open role's allocation is Ada's now; the budget has 62 h used and 138 h left.
      const after = await allocations();
      const moved = after.find((found) => found.id === ofRole[0]?.id);
      expect(moved?.resources).toEqual([expect.objectContaining({ resource_id: ada.id, amount: 4 })]);
      expect(after.filter((found) => found.resources.some((one) => one.resource_id === roleId))).toEqual([]);
      const amounts = (who: string) =>
        after
          .filter((found) => found.booking_type_id === projectId)
          .flatMap((found) => found.resources.filter((one) => one.resource_id === who).map((one) => one.amount))
          .sort();
      expect(amounts(ada.id)).toEqual([4, 6]);
      expect(amounts(ben.id)).toEqual([4]);
      const balance = await library<{ items: { used: number; requested: number; remaining: number }[] }>(
        'GET',
        `/quotas/${quotaId}/balances`,
      );
      const [found] = balance.items;
      expect((found?.used ?? 0) + (found?.requested ?? 0)).toBe(62);
      expect(found?.remaining).toBe(138);
      const planned = await library<{
        projects: { project_id: string; hours: number[] }[];
        people: { resource_id: string; hours: number[] }[];
      }>(
        'GET',
        `/plugins/products/planning/hours?from=${monday}&to=${addDays(monday, 7)}&step=week&project=${projectId}`,
      );
      expect(planned.projects.find((each) => each.project_id === projectId)?.hours).toEqual([62]);
      expect(Object.fromEntries(planned.people.map((each) => [each.resource_id, each.hours]))).toEqual({
        [ada.id]: [50],
        [ben.id]: [12],
      });

      // One click, on a phone one tap, opens Ben's allocation in the same form: from 4 to 2 hours a day, and back.
      const bens = after.find((found) => found.resources.some((one) => one.resource_id === ben.id))?.id ?? '';
      const bar = barOf(page, bens).first();
      const change = page.getByRole('dialog', { name: t('app.planning.change.title') });
      const amount = change.getByLabel(t('app.planning.allocate.unit.hours'), { exact: true });
      /** Where the bar is, once it stands still in the middle of the window. */
      const still = async () => {
        await bar.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        let last = '';
        let box = { x: 0, y: 0, width: 0, height: 0 };
        await expect(async () => {
          const now = await bar.boundingBox();
          const same = JSON.stringify(now) === last;
          last = JSON.stringify(now);
          if (now) box = now;
          expect(now !== null && same, 'the bar still moves').toBe(true);
        }).toPass({ intervals: [150], timeout: 10_000 });
        return box;
      };
      const opens = async (press: (x: number, y: number) => Promise<void>) => {
        const box = await still();
        await press(box.x + Math.min(12, box.width / 2), box.y + box.height / 2);
        await expect(change).toBeVisible();
      };
      for (const [now, next] of [
        ['4', '2'],
        ['2', '4'],
      ] as const) {
        await opens((x, y) => (run.phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)));
        await expect(amount).toHaveValue(now);
        await speaksPlanning(page);
        await amount.fill(next);
        await expect(change.locator('.planning-check')).toContainText(
          filled(t('app.planning.allocate.countedLeft'), { hours: Number(next) * 3, left: 150 - Number(next) * 3 }),
        );
        await change.getByRole('button', { name: t('app.planning.change.submit'), exact: true }).click();
        await expect(change).toHaveCount(0);
        await expect(said(page, t('app.planning.change.saved', { name: 'Ben', project: words.project }))).toBeVisible();
        await expect
          .poll(async () => (await allocations()).find(({ id }) => id === bens)?.resources[0]?.amount)
          .toBe(Number(next));
      }
      if (!run.phone) {
        const focused = () =>
          page.evaluate(() => {
            const bar = document.activeElement?.shadowRoot?.activeElement;
            return bar?.closest('[data-event-id]')?.getAttribute('data-event-id') ?? null;
          });
        // A double click opens the same form, once, and its second click presses nothing there; so does Enter on the bar.
        // Escape gives the focus back to the bar.
        await opens((x, y) => page.mouse.dblclick(x, y));
        await expect(amount).toHaveValue('4');
        await expect(page.getByRole('dialog')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(change).toHaveCount(0);
        await expect.poll(focused).toBe(bens);
        await opens(() => page.keyboard.press('Enter'));
        await page.keyboard.press('Escape');
        await expect(change).toHaveCount(0);
        await expect.poll(focused).toBe(bens);

        // A bar that was dragged was not clicked: it moves by a day and back, and nothing opens.
        const cell = await dayCell(page, monday);
        for (const way of [cell.width, -cell.width]) {
          const box = await still();
          const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
          const moved = page.waitForResponse(
            (response) => response.request().method() === 'PATCH' && response.url().includes(bens),
          );
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + way / 2, y, { steps: 8 });
          await page.mouse.move(x + way, y, { steps: 8 });
          await page.mouse.up();
          expect((await moved).status()).toBe(200);
          await page.waitForTimeout(600); // a double click's time
          await expect(page.getByRole('dialog')).toHaveCount(0);
        }
      }

      // The planner is no admin: no deleting a project, no plan of their own.
      const pia = await signedIn(planner);
      expect(
        (await pia.libraryResponse('DELETE', `/booking-types/${projectId}`, undefined, organization)).status(),
      ).toBe(403);
      expect(
        (await pia.libraryResponse('POST', '/workspaces', { name: 'Mine', time_zone: ZONE }, organization)).status(),
      ).toBe(403);
      await pia.request.dispose();

      // Projects: the planned hours; the project's page: by week, against the budget, and who's on it.
      await page.goto(`${base}/projects`);
      const listed = page
        .getByRole('table', { name: t('app.planning.projects.caption'), exact: true })
        .getByRole('row')
        .filter({ has: page.getByRole('link', { name: words.project, exact: true }) });
      await expect(listed.locator(`[data-label="${t('app.planning.project.planned')}"]`)).toHaveText(hours(62));
      await expect(listed.locator(`[data-label="${t('app.planning.shared.budget')}"]`)).toHaveText(hours(200));
      await speaksPlanning(page);
      await listed.getByRole('link', { name: words.project, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`[?&]project=${projectId}`));
      await expect(
        page.getByText(filled(t('app.planning.project.budgetUse'), { used: 62, total: 200, left: 138 })),
      ).toBeVisible();
      const byWeek = page.getByRole('table', { name: t('app.planning.project.weeks'), exact: true });
      await expect(
        byWeek.locator(`tr[data-row="${monday}"] [data-label="${t('app.planning.project.planned')}"]`),
      ).toHaveText(hours(62));
      const who = page.getByRole('table', { name: t('app.planning.project.people'), exact: true });
      await expect(who.locator('tbody tr')).toHaveCount(2);
      await expect(who.locator(`tr[data-row="${ada.id}"]`)).toContainText(hours(50));
      await expect(who.locator(`tr[data-row="${ben.id}"]`)).toContainText(hours(12));
      await speaksPlanning(page);

      // Reports: that week's heatmap marks Ada over 100 %, in words too.
      await page.goto(`${base}/reports`);
      await expect(heading).toHaveText(words.pages.reports);
      await choose(
        page.getByLabel(t('app.planning.reports.period'), { exact: true }),
        t('app.planning.reports.custom'),
      );
      await setDay(page.getByLabel(t('app.planning.reports.first'), { exact: true }), monday);
      await setDay(page.getByLabel(t('app.planning.reports.last'), { exact: true }), friday);
      const heat = page
        .locator('.planning-heatmap tbody tr')
        .filter({ has: page.getByRole('rowheader', { name: 'Ada' }) });
      const adaCell = heat.locator('td');
      await expect(adaCell).toHaveCount(1);
      await expect(adaCell).toHaveAttribute('data-level', 'over');
      await expect(adaCell).toContainText('125');
      await expect(adaCell).toContainText(t('app.planning.reports.over'));
      const benCell = page
        .locator('.planning-heatmap tbody tr')
        .filter({ has: page.getByRole('rowheader', { name: 'Ben' }) })
        .locator('td');
      await expect(benCell).not.toHaveAttribute('data-level', 'over');
      await expect(benCell).toContainText('30');
      const perProject = page.getByRole('table', { name: t('app.planning.reports.projectsCaption'), exact: true });
      await expect(
        perProject
          .getByRole('row')
          .filter({ hasText: words.project })
          .locator(`[data-label="${t('app.planning.reports.planned')}"]`),
      ).toHaveText(hours(62));
      await speaksPlanning(page);
      await alice.request.dispose();
    });

    // Its pickers are the first test's; the rest is the same in German on the phone.
    if (run.language === 'de' && !run.phone) return;

    test('Planning added later to an organization with Leave: people by team, a vacation on the row', async ({
      page,
    }, info) => {
      test.skip(!run.phone && info.project.name !== 'chromium', 'the desktop runs in Chromium');
      test.slow();
      const language: Language = run.language;
      const t = textsOf(language);
      const words = WORDS[language];
      const tag = `${language}-${info.project.name}${info.retry}-${info.repeatEachIndex}`;
      const alice = await signedIn(PEOPLE.alice);
      const organization = await organizationOf(alice, `Leave then planning ${tag}`, language);
      const library = <R>(method: string, path: string, body?: unknown) =>
        alice.library<R>(method, path, body, organization);

      // Leave, and three people in two teams.
      await alice.app('POST', '/products/products.leave', { answers: {} }, organization);
      const { items: types } = await library<{
        items: { id: string; field_defs: { key: string; options: unknown[] | null }[] }[];
      }>('GET', '/resource-types?external_id=products.person');
      const personType = types[0];
      if (!personType) throw new Error('People has no person type');
      const teams = [
        { value: 'lab', label: 'Lab' },
        { value: 'ops', label: 'Ops' },
      ];
      await library('PATCH', `/resource-types/${personType.id}`, {
        field_defs: personType.field_defs.map((def) =>
          def.key === 'team' ? { ...def, options: [...(def.options ?? []), ...teams] } : def,
        ),
      });
      const locations = await library<{ items: { id: string }[] }>('GET', '/plugins/products/locations');
      const add = (name: string, team: string) =>
        library<{ id: string; calendar_id: string }>('POST', '/plugins/products/people', {
          name,
          fields: { team, location: locations.items[0]?.id, joined: '2020-01-01' },
        });
      const emma = await add('Emma', 'lab');
      const max = await add('Max', 'lab');
      await add('Nils', 'ops');
      const monday = await workingMonday(alice, organization, emma.calendar_id);
      const [tuesday, wednesday, thursday] = [addDays(monday, 1), addDays(monday, 2), addDays(monday, 3)];

      // Emma's vacation from Monday to Wednesday, approved in both steps (she has no manager: HR decides both).
      const products = await alice.app<{ id: string; workspace_id: string | null }[]>(
        'GET',
        '/products',
        undefined,
        organization,
      );
      const leave = products.find((found) => found.id === 'products.leave')?.workspace_id ?? '';
      const leaveTypes = await every<{ id: string; name: string }>(
        alice,
        `/booking-types?workspace_id=${leave}&limit=100`,
        organization,
      );
      const vacationType = leaveTypes.find((found) => found.name === words.vacation);
      if (!vacationType) throw new Error('Leave has no vacation');
      const vacation = await library<{ id: string; status: string }>('POST', '/bookings', {
        booking_type_id: vacationType.id,
        start: startOfDay(monday, ZONE),
        end: startOfDay(thursday, ZONE),
        resources: [{ resource_id: emma.id }],
        booked_for: null,
      });
      let status = vacation.status;
      for (let step = 0; step < 3 && status !== 'confirmed'; step += 1) {
        status = (await library<{ status: string }>('POST', `/bookings/${vacation.id}/approve`, {})).status;
      }
      expect(status).toBe('confirmed');

      // Admin → Products → Add → Resource planning: its wizard asks no hours, opens the Schedule. The plan's day is the
      // first location's working day.
      await signIn(page, PEOPLE.alice, t);
      await addThroughWizard(page, t, organization, words, async (wizard) => {
        await expect(wizard.getByLabel(words.hoursLabel, { exact: true })).toHaveCount(0);
      });
      const plan = await library<PlanState & { hours_per_day: number }>('GET', '/plugins/products/planning');
      expect(plan.hours_per_day).toBe(8);

      // The people are on the Schedule, by team; Emma's vacation is on her row, away on the strip.
      await page.goto(`/o/${organization}/planning?scale=week&date=${monday}`);
      await expect(treeRows(page)).toHaveText([
        t('app.planning.shared.openRoles'),
        'Lab',
        'Emma',
        'Max',
        'Ops',
        'Nils',
      ]);
      const emmaRow = await row(page, 'Emma');
      const bars = page.locator(`os-timeline .b-sch-event-wrap[data-resource-id="${emma.id}"]`);
      await expect(bars).toHaveCount(1);
      await bars.scrollIntoViewIfNeeded();
      const shown = await bars.boundingBox();
      const [from, to] = [await dayCell(page, monday), await dayCell(page, wednesday)];
      expect(shown?.x ?? 0).toBeLessThanOrEqual(from.x + 2);
      expect((shown?.x ?? 0) + (shown?.width ?? 0)).toBeGreaterThanOrEqual(to.x + to.width - 2);
      for (const day of [monday, tuesday, wednesday]) {
        await expect(emmaRow.locator(`.os-utilization .os-u[data-start="${day}"]`)).toHaveClass(/os-u-away/);
      }
      await expect(emmaRow.locator(`.os-utilization .os-u[data-start="${thursday}"]`)).not.toHaveClass(/os-u-away/);
      const maxRow = await row(page, 'Max');
      await expect(maxRow.locator(`.os-utilization .os-u[data-start="${monday}"]`)).not.toHaveClass(/os-u-away/);
      await speaksPlanning(page);

      // The utilization agrees: Emma works two days of eight hours that week, Max five, and has 2/5 of his capacity.
      const week = `from=${startOfDay(monday, ZONE)}&to=${startOfDay(addDays(monday, 7), ZONE)}&step=week&week_start=1`;
      const utilization = await library<{
        resources: { resource_id: string; values: { present: number; available: number }[] }[];
      }>('GET', `/workspaces/${plan.workspace.id}/utilization?${week}`);
      const of = (id: string) => utilization.resources.find((found) => found.resource_id === id)?.values[0];
      expect([of(emma.id)?.present, of(max.id)?.present]).toEqual([16, 40]);
      expect((of(emma.id)?.available ?? 0) * 5).toBeCloseTo((of(max.id)?.available ?? 0) * 2);

      // Two products now: the header's product switcher (on a phone too) names Planning and offers Leave.
      const switcher = productSwitcher(page.getByRole('banner'), t);
      await expect(switcher).toHaveAccessibleName(t('app.nav.switchProduct', { product: words.product }));
      // All of its name is seen: on a phone "Ressourcenplanung" was cut by a few pixels.
      const itsName = switcher.getByText(words.product, { exact: true });
      expect(await itsName.evaluate((name) => name.scrollWidth - name.clientWidth)).toBe(0);
      await switcher.click();
      const offered = page.getByRole('menu', { name: t('app.nav.switchProduct', { product: words.product }) });
      await expect(offered.getByRole('menuitem', { name: words.product, exact: true })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await offered.getByRole('menuitem', { name: words.leave, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/o/${organization}/leave$`));
      await alice.request.dispose();
    });
  });
}
