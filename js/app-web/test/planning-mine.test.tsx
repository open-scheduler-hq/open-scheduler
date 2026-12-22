/**
 * Resource planning's My schedule (M10 spec §7.2): this week and next for the signed-in person, each day in the plan's
 * zone with each project and its hours, the days off and away from the person's calendar and leave, and a sentence
 * for an account that is nobody in People.
 */
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeRequest } from './fake-api';
import { json } from './fake-api';
import {
  ALLOCATIONS,
  expectPlanningWords,
  MEMBER,
  midnight,
  PERSON_RESOURCES,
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

/** The plan's utilization by day for `resource` from `first` on, 14 days: weekends off, the rest working. */
function utilization(resource: string, first: string, states: Record<string, State> = {}) {
  const days = Array.from({ length: 14 }, (_, index) => plus(first, index));
  return {
    step: 'day',
    time_zone: PLANNING_ZONE,
    buckets: days.map((day) => ({ start: midnight(day), end: midnight(plus(day, 1)) })),
    resources: [
      {
        resource_id: resource,
        capacity: 8,
        capacity_unit: 'h/day',
        capacity_unit_texts: {},
        values: days.map((day) => {
          const state = states[day] ?? (weekend(day) ? 'off' : 'working');
          const hours = state === 'working' ? 8 : 0;
          return { state, present: hours, available: hours, booked: 0, ratio: null, peak: null, tentative: 0 };
        }),
      },
    ],
  };
}

/** The bookings read: the allocations of the person it asks about. */
const byResource = (request: FakeRequest) =>
  json({
    items: ALLOCATIONS.filter((item) =>
      item.resources.some((resource) => resource.resource_id === request.query.get('resource_id')),
    ),
    next_cursor: null,
    allowed: {},
    users: [],
  });

function world(options: Parameters<typeof planningWorld>[0] & { states?: Record<string, State> } = {}) {
  const own = options.own?.[0]?.id ?? 'p-alice';
  return planningWorld({
    held: MEMBER,
    ...options,
    more: {
      'GET /api/v1/bookings': byResource,
      'GET /api/v1/workspaces/{workspace_id}/utilization': () =>
        json(utilization(own, '2027-03-08', options.states ?? {})),
      ...options.more,
    },
  });
}

const day = (date: string) => document.querySelector<HTMLElement>(`[data-day="${date}"]`);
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
    // Two projects on Wednesday: each with its hours, and the day's.
    const wednesday = day('2027-03-10')?.textContent ?? '';
    expect(wednesday).toContain('Apollo');
    expect(wednesday).toContain('Cosmos');
    expect(wednesday).toContain('4 h');
    expect(wednesday).toContain('10 h in all');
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
    expect(screen.getByText('You aren’t in People, so nothing is planned for you here.')).toBeTruthy();
    expect(sent(api, '/api/v1/bookings')).toEqual([]);
    expect(screen.queryByRole('heading', { level: 2, name: 'This week' })).toBeNull();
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
  });
});
