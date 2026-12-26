/**
 * Resource planning's My schedule (M10 spec §7.2): this week and next for the signed-in person, each day in the plan's
 * zone with each project and its hours as the engine counts them (the amount's share of the person's capacity, times
 * that day's working hours), the days off and away from the person's calendar and leave, a day the strip shows over
 * 100 % said in words, and a sentence for an account that is nobody in People.
 */

import { type Booking, type UtilizationValue, utilizationLevel } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pluginOut } from './admin';
import { type FakeRequest, json, productsMessages } from './fake-api';
import {
  ALLOCATIONS,
  APOLLO,
  allocation,
  COSMOS,
  expectPlanningWords,
  MEMBER,
  midnight,
  PERSON_RESOURCES,
  PLANNER,
  PLANNING_WORKSPACE,
  PLANNING_ZONE,
  planningWorld,
} from './planning';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const MINE = '/o/a/planning/mine';
/** A Wednesday, 13:00 in Berlin: this week starts on Monday 8 March. */
const NOW = new Date('2027-03-10T12:00:00Z');
const ZONE = process.env.TZ;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  process.env.TZ = 'Asia/Tokyo'; // the browser's zone never shows through
});

afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ZONE;
  vi.restoreAllMocks();
});

const plus = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

type State = 'off' | 'away' | 'working';

/** The person's capacity: hours a day. */
const CAPACITY = 8;
const FIRST = '2027-03-08';
/** The 14 days read, from Monday 8 March. */
const DAYS = Array.from({ length: 14 }, (_, index) => plus(FIRST, index));

interface Days {
  states?: Record<string, State>;
  /** A working day's hours: 8 unless said. */
  hours?: Record<string, number>;
  /** Hours booked on a day by something not on this page (another workspace's shared booking). */
  elsewhere?: Record<string, number>;
}

/**
 * The plan's utilization by day for `resource` from Monday 8 March on, 14 days, as the engine counts it (M5 spec §13.2):
 * weekends off, the rest working 8 hours or the day's `hours`; booked, each of `allocations` covering the day at its
 * amount's share of the capacity (all of it without an amount) times the day's hours, and what's `elsewhere`.
 */
function utilization(resource: string, allocations: readonly Booking[], days: Days = {}) {
  const mine = allocations.filter((item) => item.resources.some((each) => each.resource_id === resource));
  return {
    step: 'day',
    time_zone: PLANNING_ZONE,
    buckets: DAYS.map((day) => ({ start: midnight(day), end: midnight(plus(day, 1)) })),
    resources: [
      {
        resource_id: resource,
        capacity: CAPACITY,
        capacity_unit: 'h/day',
        capacity_unit_texts: {},
        values: DAYS.map((day): UtilizationValue => {
          const state = days.states?.[day] ?? (weekend(day) ? 'off' : 'working');
          const present = state === 'working' ? (days.hours?.[day] ?? 8) : 0;
          const at = Date.parse(midnight(day));
          const covering = mine.filter((item) => Date.parse(item.start) <= at && Date.parse(item.end) > at);
          const share = covering.reduce((sum, item) => {
            const amount = item.resources.find((each) => each.resource_id === resource)?.amount;
            return sum + (amount ?? CAPACITY) / CAPACITY;
          }, 0);
          const booked = state === 'working' ? share * present + (days.elsewhere?.[day] ?? 0) : 0;
          const ratio = state === 'working' && present > 0 ? booked / present : null;
          return { state, present, available: present, booked, ratio, peak: null, tentative: 0 };
        }),
      },
    ],
  };
}

/** The bookings read: those of `allocations` of the person it asks about. */
const byResource = (allocations: readonly Booking[]) => (request: FakeRequest) =>
  json({
    items: allocations.filter((item) =>
      item.resources.some((resource) => resource.resource_id === request.query.get('resource_id')),
    ),
    next_cursor: null,
    allowed: {},
    users: [],
  });

function world(options: Parameters<typeof planningWorld>[0] & Days = {}) {
  const own = options.own?.[0]?.id ?? 'p-alice';
  const allocations = options.bookings ?? ALLOCATIONS;
  return planningWorld({
    held: MEMBER,
    ...options,
    more: {
      'GET /api/v1/bookings': byResource(allocations),
      'GET /api/v1/workspaces/{workspace_id}/utilization': () => json(utilization(own, allocations, options)),
      ...options.more,
    },
  });
}

const day = (date: string) => document.querySelector<HTMLElement>(`[data-day="${date}"]`);
const overOn = (date: string) => day(date)?.querySelector('.planning-day-over')?.textContent ?? null;
const sent = (api: ReturnType<typeof world>, path: string) =>
  api.requests.filter((request) => request.method === 'GET' && request.path === path);

async function open(api: ReturnType<typeof world>) {
  const view = renderApp(MINE, api);
  await screen.findByRole('heading', { level: 1, name: 'My schedule' });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  return view;
}

describe('My schedule', () => {
  it('shows this week and next, each day with its projects and their hours', async () => {
    await open(world({ states: { '2027-03-12': 'away' } }));
    expect(screen.getByRole('heading', { level: 2, name: 'This week' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Next week' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Monday, March 8' })).toBeTruthy();
    expect(day('2027-03-08')?.textContent).toContain('Apollo');
    expect(day('2027-03-08')?.textContent).toContain('6 h');
    expect(day('2027-03-08')?.textContent).not.toContain('Cosmos');
    // Two projects on Wednesday: each with its hours, and the day's, over its 8 working hours.
    const wednesday = day('2027-03-10')?.textContent ?? '';
    expect(wednesday).toContain('Apollo');
    expect(wednesday).toContain('Cosmos');
    expect(wednesday).toContain('4 h');
    expect(wednesday).toContain('10 h of 8 h: too much');
    expect(day('2027-03-10')?.getAttribute('aria-current')).toBe('date');
    expect(day('2027-03-09')?.getAttribute('aria-current')).toBeNull();
    // Away on Friday (leave), off at the weekend.
    expect(day('2027-03-12')?.textContent).toContain('Away');
    expect(day('2027-03-13')?.textContent).toContain('Day off');
    expect(day('2027-03-13')?.textContent).not.toContain('Apollo');
    // Nothing next week.
    expect(screen.getByText('Nothing is planned for you.')).toBeTruthy();
    expect(day('2027-03-15')).toBeNull();
  });

  it('reads the person’s allocations and days of these two weeks in the plan’s zone', async () => {
    const api = world();
    await open(api);
    const [bookings] = sent(api, '/api/v1/bookings');
    expect(bookings?.query.get('workspace_id')).toBe(PLANNING_WORKSPACE);
    expect(bookings?.query.get('resource_id')).toBe('p-alice');
    expect(bookings?.query.get('from')).toBe(midnight('2027-03-08'));
    expect(bookings?.query.get('to')).toBe(midnight('2027-03-22'));
    expect(bookings?.query.getAll('status').sort()).toEqual(['confirmed', 'requested']);
    const [days] = sent(api, `/api/v1/workspaces/${PLANNING_WORKSPACE}/utilization`);
    expect(days?.query.get('step')).toBe('day');
    expect(days?.query.get('week_start')).toBe('1');
    expect(days?.query.get('from')).toBe(midnight('2027-03-08'));
    expect(days?.query.get('to')).toBe(midnight('2027-03-22'));
  });

  it('starts the week on the plan’s day, in its zone, over a change of the clocks', async () => {
    // Sunday 23:30 UTC is Monday 00:30 in Berlin: its week, not UTC's (nor Tokyo's); the clocks change on 28 March.
    vi.setSystemTime(new Date('2027-03-14T23:30:00Z'));
    const api = world({ own: PERSON_RESOURCES.filter((person) => person.id === 'p-ben') });
    await open(api);
    const [bookings] = sent(api, '/api/v1/bookings');
    expect(bookings?.query.get('from')).toBe(midnight('2027-03-15'));
    expect(bookings?.query.get('to')).toBe('2027-03-28T22:00:00.000Z');
    expect(screen.getByRole('heading', { level: 3, name: 'Monday, March 15' })).toBeTruthy();
  });

  it('shows each allocation’s hours as the engine counts them: 6 of 8 on a 4-hour Friday is 3 h, not over', async () => {
    await open(world({ hours: { '2027-03-12': 4 } }));
    expect(day('2027-03-08')?.textContent).toContain('6 h'); // a full day: as before
    const friday = day('2027-03-12')?.textContent ?? '';
    expect(friday).toContain('Apollo');
    expect(friday).toContain('3 h');
    expect(friday).not.toContain('6 h');
    expect(overOn('2027-03-12')).toBeNull();
  });

  it('adds a day’s hours up, its own allocations’ share of that day', async () => {
    // Thursday works 4 hours: Apollo's 6 of 8 and Cosmos's 4 of 8 are 3 h and 2 h, over 100 % as on a full day.
    await open(world({ hours: { '2027-03-11': 4 } }));
    const thursday = day('2027-03-11')?.textContent ?? '';
    expect(thursday).toContain('3 h');
    expect(thursday).toContain('2 h');
    expect(overOn('2027-03-11')).toBe('5 h of 4 h: too much');
  });

  it('says a day over in words, not by colour alone: two allocations of 6 and 4 on an 8-hour day', async () => {
    await open(world());
    expect(overOn('2027-03-10')).toBe('10 h of 8 h: too much');
    // The day's whole is said once: "of 8" holds it.
    expect(day('2027-03-10')?.textContent).not.toContain('in all');
    expect(overOn('2027-03-08')).toBeNull(); // 6 of 8
  });

  it('marks over exactly the days the strip shows above 100 %, with the engine’s hours', async () => {
    // Monday has 3 hours more booked elsewhere: the engine's 9 of 8 is over, though Apollo alone is 6.
    const days: Days = { hours: { '2027-03-12': 4 }, elsewhere: { '2027-03-08': 3 } };
    const answer = utilization('p-alice', ALLOCATIONS, days);
    await open(world({ ...days, more: { 'GET /api/v1/workspaces/{workspace_id}/utilization': () => json(answer) } }));
    const values = answer.resources[0]?.values ?? [];
    DAYS.forEach((date, index) => {
      const value = values[index];
      expect(overOn(date) !== null, date).toBe(value !== undefined && utilizationLevel(value) === 'over');
    });
    expect(overOn('2027-03-08')).toBe('9 h of 8 h: too much');
  });

  it('marks no day away as over, and gives it no hours: the person isn’t there', async () => {
    await open(world({ states: { '2027-03-10': 'away' } }));
    const wednesday = day('2027-03-10')?.textContent ?? '';
    expect(wednesday).toContain('Away');
    expect(wednesday).toContain('Apollo');
    expect(wednesday).not.toMatch(/\d h/);
    expect(overOn('2027-03-10')).toBeNull();
  });

  it('counts an allocation without an amount as all of the day’s hours', async () => {
    const whole = allocation('p-alice', APOLLO.id, '2027-03-08', '2027-03-13', 8, {
      resources: [{ resource_id: 'p-alice', amount: null }],
    });
    await open(world({ bookings: [whole], hours: { '2027-03-12': 4 } }));
    expect(day('2027-03-08')?.textContent).toContain('8 h');
    expect(day('2027-03-12')?.textContent).toContain('4 h');
    expect(day('2027-03-12')?.textContent).not.toContain('8 h');
    expect(document.querySelector('.planning-day-over')).toBeNull();
  });

  it('marks a tentative allocation', async () => {
    const ben = PERSON_RESOURCES.filter((person) => person.id === 'p-ben');
    await open(world({ own: ben }));
    expect(day('2027-03-08')?.textContent).toContain('Borealis');
    expect(day('2027-03-08')?.textContent).toContain('2 h');
    expect(day('2027-03-08')?.textContent).toContain('Tentative');
    // Ben's allocation runs into next week.
    expect(day('2027-03-15')?.textContent).toContain('Borealis');
  });

  it('tells an account that is nobody in People so, and reads nothing more', async () => {
    const api = world({ own: [], plan: { own_person_id: null } });
    await open(api);
    expect(await screen.findByText(/^You aren’t in People, so nothing is planned for you here\./)).toBeTruthy();
    expect(screen.getByText(/HR can link your account/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add yourself' })).toBeNull();
    expect(sent(api, '/api/v1/bookings')).toEqual([]);
    expect(screen.queryByRole('heading', { level: 2, name: 'This week' })).toBeNull();
  });

  it('offers who may add people to add themself', async () => {
    const more = {
      'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: ['products.people_write'] }),
    };
    renderApp(MINE, world({ own: [], plan: { own_person_id: null }, more }));
    const add = await screen.findByRole('link', { name: 'Add yourself' });
    expect(add.getAttribute('href')).toBe('/o/a/people/new?me=1');
    expect(screen.getByRole('link', { name: 'Open People' }).getAttribute('href')).toBe('/o/a/people');
    expect(screen.queryByText(/HR can link your account/)).toBeNull();
  });

  it.each(['en', 'de'] as const)('says none of the engine’s words (%s)', async (language) => {
    const view = renderApp(MINE, world({ language, states: { '2027-03-12': 'away' } }));
    await waitFor(() => expect(view.container.querySelector('[data-day="2027-03-08"]')).not.toBeNull());
    expectPlanningWords(document.body, language);
  });

  it('says the days in German', async () => {
    renderApp(MINE, world({ language: 'de' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Diese Woche' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Montag, 8. März' })).toBeTruthy();
    expect(day('2027-03-13')?.textContent).toContain('Frei');
    expect(overOn('2027-03-10')).toBe('10 Std. von 8 Std.: überplant');
  });
});

describe('what comes after these two weeks', () => {
  const titles = () =>
    within(screen.getByRole('main'))
      .queryAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
  /** Answers the bookings overlapping the window asked for, as the server does: as they were made, not by start. */
  const windowed = (allocations: readonly Booking[]) => (request: FakeRequest) => {
    const [from, to] = [request.query.get('from') ?? '', request.query.get('to') ?? ''].map(Date.parse) as [
      number,
      number,
    ];
    const found = allocations.filter((item) => Date.parse(item.start) < to && Date.parse(item.end) > from);
    return json({
      items: found.slice(0, Number(request.query.get('limit') ?? 100)),
      next_cursor: null,
      allowed: {},
      users: [],
    });
  };
  const LATER = [
    allocation('p-alice', COSMOS.id, '2027-05-03', '2027-05-08', 4),
    allocation('p-alice', APOLLO.id, '2027-04-14', '2027-04-17', 4),
  ];
  const later = (allocations: readonly Booking[], language?: 'de') =>
    world({ bookings: [...allocations], language, more: { 'GET /api/v1/bookings': windowed(allocations) } });

  it('says the next project and its first day when these two weeks are empty', async () => {
    await open(later(LATER));
    expect(await screen.findByText('Next: Apollo, from Wednesday, April 14.')).toBeTruthy();
    expect(screen.getAllByText('Nothing is planned for you.')).toHaveLength(2);
  });

  it('says so in German', async () => {
    renderApp(MINE, later(LATER, 'de'));
    expect(await screen.findByText('Als Nächstes: Apollo, ab Mittwoch, 14. April.')).toBeTruthy();
  });

  it('says nothing of it when something is planned, or nothing comes', async () => {
    const api = later([...ALLOCATIONS, ...LATER]);
    const view = await open(api);
    expect(screen.queryByText(/^Next: /)).toBeNull();
    expect(sent(api, '/api/v1/bookings')).toHaveLength(1);
    view.unmount();
    await open(later([]));
    expect(screen.queryByText(/^Next: /)).toBeNull();
  });

  it('pages by two weeks, later and earlier, and back', async () => {
    const api = later(LATER);
    await open(api);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(titles()).toEqual(['Week of March 22', 'Week of March 29']));
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(titles()).toEqual(['Week of April 5', 'Week of April 12']));
    expect(day('2027-04-14')?.textContent).toContain('Apollo');
    const asked = sent(api, '/api/v1/bookings').at(-1);
    expect(asked?.query.get('from')).toBe('2027-04-04T22:00:00.000Z'); // summer time by then
    expect(asked?.query.get('to')).toBe('2027-04-18T22:00:00.000Z');
    fireEvent.click(screen.getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(titles()).toEqual(['Week of March 22', 'Week of March 29']));
    fireEvent.click(screen.getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(titles()).toEqual(['This week', 'Next week']));
    fireEvent.click(screen.getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(titles()).toEqual(['Week of February 22', 'Week of March 1']));
  });

  it('comes back to this week with one press, and names the year of another one', async () => {
    await open(later(LATER));
    for (let page = 0; page < 6; page += 1) fireEvent.click(screen.getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(titles()).toEqual(['Week of December 14, 2026', 'Week of December 21, 2026']));
    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    await waitFor(() => expect(titles()).toEqual(['This week', 'Next week']));
  });

  it('names nothing as next on weeks that are over', async () => {
    const before = allocation('p-alice', COSMOS.id, '2027-03-02', '2027-03-04', 4);
    const api = later([before, ...LATER]);
    await open(api);
    fireEvent.click(screen.getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(titles()).toEqual(['Week of February 22', 'Week of March 1']));
    fireEvent.click(screen.getByRole('button', { name: 'Earlier' }));
    await waitFor(() => expect(titles()).toEqual(['Week of February 8', 'Week of February 15']));
    expect(screen.getAllByText('Nothing is planned for you.')).toHaveLength(2);
    expect(screen.queryByText(/^Next: /)).toBeNull();
  });

  it('never shows one page’s days under another’s titles', async () => {
    let answer: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    let asked = 0;
    const slow = (request: FakeRequest) => {
      asked += 1;
      return asked === 1 ? windowed(ALLOCATIONS)(request) : held.then((response) => response.clone());
    };
    await open(world({ more: { 'GET /api/v1/bookings': slow } }));
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(titles()).toEqual(['This week', 'Next week']);
    expect(day('2027-03-08')?.textContent).toContain('Apollo');
    answer(json({ items: [], next_cursor: null, allowed: {}, users: [] }));
    await waitFor(() => expect(titles()).toEqual(['Week of March 22', 'Week of March 29']));
    expect(day('2027-03-08')).toBeNull();
  });
});

describe('My schedule’s Subscribe', () => {
  const PATH = `/v1/plugins/ics/f/${'B'.repeat(43)}.ics`;
  const subscribing = (options: Parameters<typeof world>[0] = {}) => {
    const feeds: unknown[] = [];
    const api = world({
      ...options,
      more: {
        'GET /api/v1/plugins': () =>
          json([
            pluginOut('ics', { builtin: true }),
            pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
          ]),
        'POST /api/v1/plugins/ics/feeds': (request) => {
          feeds.push(request.body);
          return json({ id: 'f-1', name: 'My schedule', url: `http://inner:8000${PATH}`, path: PATH }, 201);
        },
      },
    });
    return { api, feeds };
  };

  it('makes a feed of the person’s own allocations, with their details, and says where its address goes', async () => {
    const { api, feeds } = subscribing();
    await open(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Subscribe' }));
    const element = await screen.findByRole('dialog', { name: 'Subscribe in a calendar app' });
    const dialog = within(element);
    expect(
      dialog.getByText(/^Calendar apps can show your own allocations, whoever entered them, through a private address/),
    ).toBeTruthy();
    expect((dialog.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('My schedule');
    expect(dialog.queryByRole('checkbox', { name: /entered/ })).toBeNull();
    expectPlanningWords(element, 'en');
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    const shown = within(await screen.findByRole('dialog', { name: 'Your calendar address' }));
    expect((shown.getByRole('textbox', { name: 'Calendar address' }) as HTMLInputElement).value).toBe(
      `${window.location.origin}/api${PATH}`,
    );
    expect(shown.getByText(/^In Google Calendar: Other calendars/)).toBeTruthy();
    expect(feeds).toEqual([
      {
        name: 'My schedule',
        workspace_ids: [PLANNING_WORKSPACE],
        mine: true,
        for_me: true,
        details: true,
        locale: 'en',
      },
    ]);
  });

  it('asks a planner about the allocations they entered for others', async () => {
    const { api } = subscribing({ held: PLANNER });
    await open(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Subscribe' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('checkbox', { name: 'Also allocations I entered for others' })).toBeTruthy();
  });

  it('isn’t there for an account that is nobody in People: its feed would be empty', async () => {
    const { api } = subscribing({ own: [], plan: { own_person_id: null } });
    await open(api);
    await screen.findByText(/^You aren’t in People/);
    expect(screen.queryByRole('button', { name: 'Subscribe' })).toBeNull();
  });
});
