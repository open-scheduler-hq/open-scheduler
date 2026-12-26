/**
 * Resource planning's place in the app (M10 spec §2.4, §7.2, §9): its builtin pages and who sees which, its words over
 * the elements' and the library's, and the links that open its Schedule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { createRegistry, createTranslator, pluginMessages } from '@open-scheduler/core';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useI18n } from '../src/i18n/provider';
import { forbiddenIn } from '../src/products/equipment/admin-words';
import { type PlanningData, type PlanRow, planRows, usePlanning, usePlanPeople } from '../src/products/planning/data';
import { PLANNING_PAGES } from '../src/products/planning/pages';
import { planningRegistry, planningWords } from '../src/products/planning/words';
import { ShellProvider } from '../src/products/shell-data';
import { ProductWords } from '../src/products/words';
import { resourceOut } from './admin';
import { appMessages } from './app-texts';
import { json, refused } from './fake-api';
import { BERLIN } from './people';
import {
  ACME,
  ADMIN,
  expectPlanningWords,
  GLOBEX,
  MEMBER,
  PERSON_TYPE,
  PLANNER,
  PLANNING,
  PLANNING_WORKSPACE,
  planningForbiddenIn,
  planningText,
  planningWorld,
} from './planning';
import { renderApp, renderTree } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const CORE = Object.fromEntries(
  (['en', 'de'] as const).map((language) => [
    language,
    JSON.parse(readFileSync(join(import.meta.dirname, `../../core/src/i18n/${language}.json`), 'utf8')) as Record<
      string,
      string
    >,
  ]),
) as Record<'en' | 'de', Record<string, string>>;

/** The texts of the list of a person's calendar feeds, which their settings show, outside every product. */
const FEEDS_LIST = /^ui\.ics\.feeds_/;

type Element = ReturnType<typeof parse>[number];

/** What a message shows: its literal text in every branch, an argument a space; never an argument's name or keys. */
function shownOf(elements: Element[]): string {
  return elements
    .map((element) => {
      if (element.type === TYPE.literal) return element.value;
      if ('options' in element)
        return Object.values(element.options)
          .map((option) => shownOf(option.value))
          .join(' ');
      if ('children' in element) return shownOf(element.children);
      return ' ';
    })
    .join('');
}

function argumentsOf(elements: Element[], into = new Set<string>()): Set<string> {
  for (const element of elements) {
    if ('value' in element && element.type !== 0 && typeof element.value === 'string') into.add(element.value);
    if ('options' in element) for (const option of Object.values(element.options)) argumentsOf(option.value, into);
    if ('children' in element) argumentsOf(element.children, into);
  }
  return into;
}

const LANGUAGES = ['en', 'de'] as const;

/** Each page's address and its title as the server names it (the fake plugin's texts are English only). */
const PAGES = [
  ['/o/a/planning', 'Schedule'],
  ['/o/a/planning/mine', 'My schedule'],
  ['/o/a/planning/projects', 'Projects'],
  ['/o/a/planning/reports', 'Reports'],
  ['/o/a/planning/settings', 'Settings'],
] as const;

const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the builtin pages', () => {
  it('has a page for each one the product declares', () => {
    const declared = PLANNING.pages.map((page) => (page.delivery as { page: string }).page);
    expect(declared.filter((page) => !(page in PLANNING_PAGES))).toEqual([]);
    expect(Object.keys(PLANNING_PAGES).sort()).toEqual([...declared].sort());
  });

  it.each(PAGES.flatMap(([path, title]) => LANGUAGES.map((language) => [path, title, language] as const)))(
    'draws %s for a planner (%s, %s), without the engine’s words',
    async (path, title, language) => {
      renderApp(path, planningWorld({ held: PLANNER, language }));
      expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy();
      await loaded();
      expectPlanningWords(document.body, language);
    },
  );

  it('shows a planner every page, in the product’s order', async () => {
    renderApp('/o/a/planning', planningWorld({ held: PLANNER }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    await within(nav).findByRole('link', { name: 'Settings' });
    const links = within(nav)
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href')?.startsWith('/o/a/planning'));
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Schedule', '/o/a/planning'],
      ['My schedule', '/o/a/planning/mine'],
      ['Projects', '/o/a/planning/projects'],
      ['Reports', '/o/a/planning/reports'],
      ['Settings', '/o/a/planning/settings'],
    ]);
  });

  it('shows the plan’s admin Reports and Settings too', async () => {
    renderApp('/o/a/planning', planningWorld({ held: ADMIN }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    expect(await within(nav).findByRole('link', { name: 'Reports' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Settings' })).toBeTruthy();
  });

  it.each(['reports', 'settings'])('shows a team member no %s, and the page isn’t theirs', async (page) => {
    const app = renderApp('/o/a/planning', planningWorld({ held: MEMBER }));
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    expect(await within(nav).findByRole('link', { name: 'Projects' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'My schedule' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'Reports' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Settings' })).toBeNull();
    app.unmount();
    renderApp(`/o/a/planning/${page}`, planningWorld({ held: MEMBER }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('shows the not-found page in an organization without Planning', async () => {
    renderApp('/o/a/planning', planningWorld({ more: { 'GET /api/app/v1/products': () => json([]) } }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('shows the not-found page while Planning is switched off', async () => {
    const off = { ...PLANNING, enabled: false };
    renderApp('/o/a/planning/projects', planningWorld({ more: { 'GET /api/app/v1/products': () => json([off]) } }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('shows the not-found page for a page this version doesn’t have', async () => {
    const strange = {
      ...PLANNING,
      pages: [{ ...PLANNING.pages[0], delivery: { kind: 'builtin', page: 'planning.later' } }],
    };
    renderApp('/o/a/planning', planningWorld({ more: { 'GET /api/app/v1/products': () => json([strange]) } }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it('opens the Schedule for a link to the plan, with its day', async () => {
    const dated = renderApp(`/o/a/w/${PLANNING_WORKSPACE}?view=timeline&date=2027-03-08`, planningWorld());
    await waitFor(() => expect(dated.location()).toBe('/o/a/planning?date=2027-03-08'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Schedule' })).toBeTruthy();
    dated.unmount();
    const plain = renderApp(`/o/a/w/${PLANNING_WORKSPACE}`, planningWorld());
    await waitFor(() => expect(plain.location()).toBe('/o/a/planning'));
  });
});

describe('Planning’s words', () => {
  const server = { names: new Set<string>(), messages: {} } as unknown as Parameters<typeof pluginMessages>[1];

  it('go over the registry’s own, which still gives everything else, also what is added later', () => {
    const base = createRegistry();
    const forked = planningRegistry(base);
    base.add('toolbarActions', { id: 'x', plugin: 'demo', label: 'X', run: () => undefined });
    expect(forked.list('toolbarActions').map((item) => item.id)).toEqual(['x']);
    for (const [language, text] of [
      ['en', 'Projects'],
      ['de', 'Projekte'],
    ] as const) {
      const translator = createTranslator(language, { messages: pluginMessages(forked, server, language) });
      expect(translator.t('ui.filter.types')).toBe(text);
    }
    expect(planningRegistry(base)).toBe(forked); // the same one each time, so the elements don't start over
  });

  it.each(LANGUAGES)('replace existing %s texts, with arguments those have', (language) => {
    const words = planningWords(language);
    expect(Object.keys(words).length).toBeGreaterThan(30);
    for (const [code, text] of Object.entries(words)) {
      const original = { ...CORE[language], ...appMessages[language] }[code];
      expect(original, code).toBeDefined();
      const known = argumentsOf(parse(original ?? ''));
      expect(
        [...argumentsOf(parse(text))].filter((name) => !known.has(name)),
        code,
      ).toEqual([]);
    }
  });

  it('have the same codes in both languages', () => {
    expect(Object.keys(planningWords('de')).sort()).toEqual(Object.keys(planningWords('en')).sort());
  });

  it.each(LANGUAGES)('leave no text of the elements, a booking or a series saying an engine word in %s', (language) => {
    // Every text the Schedule's timeline, its filter panel, menus, tooltips and forms, and a refusal of a move or of a
    // repeating allocation's change may say: each `ui.*`, `booking.*` and `series.*` code, as the Planning registry
    // gives it.
    const said: Record<string, string> = Object.assign(
      {},
      CORE[language],
      ...pluginMessages(planningRegistry(createRegistry()), server, language),
    );
    const codes = [...new Set([...Object.keys(CORE.en), ...Object.keys(CORE[language])])].filter(
      (code) => /^(ui|booking|series)\./.test(code) && !FEEDS_LIST.test(code),
    );
    expect(codes.length).toBeGreaterThan(200);
    expect(codes.filter((code) => code.startsWith('series.')).length).toBeGreaterThan(5);
    const found = codes.flatMap((code) => {
      const words = planningForbiddenIn(shownOf(parse(said[code] ?? '')), language);
      return words.length > 0 ? [`${code}: ${words.join(', ')}`] : [];
    });
    expect(found).toEqual([]);
  });

  it.each([
    ['en', 'Only my allocations', 'Also allocations I entered for others'],
    ['de', 'Nur meine Zuteilungen', 'Auch Zuteilungen, die ich für andere eingetragen habe'],
  ] as const)('ask whose allocations a calendar feed has, in %s', (language, mine, entered) => {
    const messages = pluginMessages(planningRegistry(createRegistry()), server, language);
    const { t } = createTranslator(language, { messages });
    expect([t('ui.ics.mine'), t('ui.ics.entered')]).toEqual([mine, entered]);
  });

  it('leave the list of calendar feeds as it is: no page of a product shows it', () => {
    const naming = (folder: string, what: RegExp) => {
      const root = join(import.meta.dirname, '../..', folder);
      return readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((name) => /\.tsx?$/.test(name) && what.test(readFileSync(join(root, name), 'utf8')))
        .map((name) => name.replaceAll('\\', '/'));
    };
    expect(naming('elements/src', /ui\.ics\.feeds_/)).toEqual(['builtin/ics-feeds-panel.ts']);
    // Neither its texts, nor what mounts a plugin's panel, nor one of the three pages that do.
    const shows = /ui\.ics\.feeds_|mountSettingsPanel|\/(settings\/panel|admin\/workspace-panel|admin\/plugins)'/;
    expect(naming('app-web/src/products', shows)).toEqual([]);
    expect(Object.keys(planningWords('en')).filter((code) => FEEDS_LIST.test(code))).toEqual([]);
  });

  it('finds a booking’s words, but not in an argument’s name nor inside another word', () => {
    const shown = (text: string, language: 'en' | 'de') => planningForbiddenIn(shownOf(parse(text)), language);
    expect(
      shown('{n, plural, one {Makes one booking} other {# bookings}} {resource_name}, booked, Type', 'en'),
    ).toEqual(['booking', 'bookings', 'booked', 'Type']);
    expect(
      shown('{x, select, buchung {Buchungen} other {überbucht}}, gebucht, Art, Ressource, Umbuchung', 'de'),
    ).toEqual(['Ressource', 'Buchungen', 'überbucht', 'gebucht', 'Art']);
  });

  it('say how many hours a day are over 100%', () => {
    expect(planningWords('en')['booking.over_capacity']).toMatch(/^Over 100%/);
    expect(planningWords('de')['booking.over_capacity']).toMatch(/^Über 100 %/);
  });

  it.each(LANGUAGES)('and its %s texts never use the engine’s', (language) => {
    const texts = Object.entries(appMessages[language]).filter(([key]) => key.startsWith('app.planning.'));
    expect(texts.length).toBeGreaterThan(30);
    const found = texts.filter(([, text]) => forbiddenIn(text.replace(/\{\w+(, \w+)*/g, ''), language).length > 0);
    expect(found).toEqual([]);
  });

  it('say "Zuteilung" in German, never "Zuweisung"', () => {
    const texts = Object.entries(appMessages.de).filter(([key]) => key.startsWith('app.planning.'));
    expect(texts.filter(([, text]) => /zuweisung/i.test(text))).toEqual([]);
    expect(texts.some(([, text]) => /Zuteilung/.test(text))).toBe(true);
  });

  it('say "offene Stelle" in German, never "offene Rolle": a role is what a person may do', () => {
    const texts = Object.entries(appMessages.de).filter(([key]) => key.startsWith('app.planning.'));
    expect(texts.filter(([, text]) => /offenen? Rolle/i.test(text))).toEqual([]);
    expect(appMessages.de['app.planning.shared.openRoles']).toBe('Offene Stellen');
  });

  it('call a planner "Planer" in German, as the server names the role', () => {
    const texts = Object.entries(appMessages.de).filter(([key]) => key.startsWith('app.planning.'));
    expect(texts.filter(([, text]) => /Planerin/.test(text)).map(([key]) => key)).toEqual([]);
    expect(appMessages.de['app.planning.allocate.noProjects']).toMatch(/\bPlaner\b/);
    expect(appMessages.de['app.planning.words.ui.form.noOpenType']).toMatch(/\bPlaner\b/);
  });

  it('say an allocation that meets leave finds the person away', () => {
    expect(planningWords('en')['booking.conflict']).toMatch(/ is away from /);
    expect(planningWords('de')['booking.conflict']).toMatch(/ abwesend\.$/);
  });

  it('are what an allocation says on its own page', async () => {
    renderTree(
      '/o/a/planning',
      planningWorld(),
      <ShellProvider organization="a">
        <ProductWords workspace={PLANNING_WORKSPACE}>
          <Said code="app.booking.title" />
        </ProductWords>
      </ShellProvider>,
    );
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Allocation'));
  });

  it('are checked in labels and titles too', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button aria-label="Resources">x</button><input placeholder="Booking type">';
    expect(forbiddenIn(planningText(root), 'en')).toEqual(['Resources', 'Booking type']);
  });
});

function Said(props: { code: string }) {
  const { t } = useI18n();
  return <output>{t(props.code)}</output>;
}

function Probe() {
  const plan = usePlanning('a', PLANNING_WORKSPACE);
  if (!plan.data) return <output>reading</output>;
  const { projectsOfClient, clients, projects, ...rest } = plan.data;
  return (
    <output>
      {JSON.stringify({
        ...rest,
        clients: [...clients.values()],
        projects: [...projects.values()],
        ofAcme: projectsOfClient(ACME.id).map((project) => project.name),
        ofNone: projectsOfClient(null).map((project) => project.name),
      })}
    </output>
  );
}

function PeopleProbe() {
  const plan = usePlanning('a', PLANNING_WORKSPACE);
  return plan.data ? <Rows data={plan.data} /> : <output>reading</output>;
}

function Rows(props: { data: PlanningData }) {
  const rows = usePlanPeople(props.data);
  return <output>{rows.data ? JSON.stringify(rows.data) : 'reading'}</output>;
}

const read = async () => {
  await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe('reading'));
  return JSON.parse(screen.getByRole('status').textContent ?? '');
};

describe('usePlanning', () => {
  it('reads the plan: its zone and week, what the person may do, its clients, projects and open roles', async () => {
    renderTree('/o/a/planning', planningWorld({ held: PLANNER }), <Probe />);
    expect(await read()).toEqual({
      workspace: PLANNING_WORKSPACE,
      zone: 'Europe/Berlin',
      weekStart: 1,
      can: { plan: true, roles: true, reports: true },
      prototypeId: 'bt-project',
      openRolesNode: 'n-open',
      personType: 'type-person',
      roleType: 'type-role',
      ownPerson: 'p-alice',
      hoursPerDay: 8,
      defaultAllocation: 4,
      clients: [ACME, GLOBEX],
      projects: [
        {
          id: 'bt-apollo',
          name: 'Apollo',
          color: ACME.color,
          archived: false,
          clientId: ACME.id,
          start: '2027-01-04',
          end: '2027-06-30',
          status: 'active',
          budget: { quotaId: 'q-apollo', hours: 200 },
          defaultAmount: 4,
        },
        {
          id: 'bt-borealis',
          name: 'Borealis',
          color: GLOBEX.color,
          archived: false,
          clientId: GLOBEX.id,
          start: '2027-03-01',
          end: null,
          status: 'tentative',
          budget: { quotaId: 'q-borealis', hours: 120 },
          defaultAmount: 4,
        },
        {
          id: 'bt-cosmos',
          name: 'Cosmos',
          color: '#8b5cf6',
          archived: false,
          clientId: null,
          start: null,
          end: null,
          status: 'active',
          budget: { quotaId: 'q-cosmos', hours: 80 },
          defaultAmount: 4,
        },
      ],
      roles: [{ id: 'r-designer', name: 'Senior designer', capacity: 8, activeUntil: null, nodeId: 'n-r-designer' }],
      ofAcme: ['Apollo'],
      ofNone: ['Cosmos'],
    });
  });

  it('gives an open role the Role type’s hours, which no page changes', () => {
    const change = (role: PlanningData['roles'][number]) => {
      // @ts-expect-error: an open role has no hours of its own (the plan's working day), so none to send.
      role.capacity = 6;
    };
    expect(change).toBeTypeOf('function');
  });

  it('lets a team member do none of the planner’s things', async () => {
    renderTree('/o/a/planning', planningWorld({ held: MEMBER }), <Probe />);
    expect((await read()).can).toEqual({ plan: false, roles: false, reports: false });
  });

  it('lets someone who edits teams in People handle open roles only', async () => {
    renderTree('/o/a/planning', planningWorld({ held: MEMBER, can: { roles: true } }), <Probe />);
    expect((await read()).can).toEqual({ plan: false, roles: true, reports: false });
  });

  it('says what went wrong when the plan can’t be read', async () => {
    const world = planningWorld({
      held: PLANNER,
      more: { 'GET /api/v1/plugins/products/planning': () => refused(409, 'products.planning_missing') },
    });
    renderApp('/o/a/planning/projects', world);
    expect(await screen.findByRole('alert')).toBeTruthy();
    await loaded();
    expectPlanningWords(document.body, 'en');
  });
});

describe('usePlanPeople', () => {
  it('reads the plan’s people by name with their team, job role and skills as named, then its open roles', async () => {
    renderTree('/o/a/planning', planningWorld({ held: PLANNER }), <PeopleProbe />);
    const rows = await read();
    expect(rows.map((row: PlanRow) => [row.name, row.kind, row.capacity, row.team, row.jobRole, row.skills])).toEqual([
      ['Alice', 'person', 8, 'Engineering', 'Engineer', ['Python', 'React']],
      ['Ben', 'person', 4, 'Engineering', 'Engineer', ['Python']],
      ['Cleo', 'person', 8, 'Sales', 'Sales lead', ['German']],
      ['Dan', 'person', 8, 'Design', 'Designer', ['React']],
      ['Senior designer', 'role', 8, null, null, []],
    ]);
    expect(rows[0]).toEqual({
      id: 'p-alice',
      name: 'Alice',
      kind: 'person',
      capacity: 8,
      team: 'Engineering',
      jobRole: 'Engineer',
      skills: ['Python', 'React'],
      location: BERLIN,
      userId: 'u-alice',
      activeUntil: null,
    });
    expect(rows[4]).toMatchObject({ location: null, userId: null, activeUntil: null });
  });
});

describe('planRows', () => {
  const data = (roles: PlanningData['roles'] = []) => ({ personType: 'type-person', roles }) as unknown as PlanningData;

  it('names a value the Person type doesn’t list as it is, leaves out what isn’t a person, and keeps who left', () => {
    const people = [
      resourceOut({
        id: 'p-x',
        name: 'Xena',
        resource_type_id: 'type-person',
        fields: { team: 'gone', job_role: '', skills: ['python', 3] },
        active_until: '2027-02-28',
      }),
      resourceOut({ id: 'r-room', name: 'Room', resource_type_id: 'type-room' }),
    ];
    const closed = [{ id: 'r-old', name: 'Old role', capacity: 6, activeUntil: '2027-01-31', nodeId: null }];
    expect(planRows(data(closed), people, PERSON_TYPE)).toEqual([
      {
        id: 'p-x',
        name: 'Xena',
        kind: 'person',
        capacity: 1,
        team: 'gone',
        jobRole: null,
        skills: ['Python'],
        location: null,
        userId: null,
        activeUntil: '2027-02-28',
      },
      {
        id: 'r-old',
        name: 'Old role',
        kind: 'role',
        capacity: 6,
        team: null,
        jobRole: null,
        skills: [],
        location: null,
        userId: null,
        activeUntil: '2027-01-31',
      },
    ]);
  });
});
