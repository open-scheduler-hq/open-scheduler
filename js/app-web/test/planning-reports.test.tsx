/**
 * Resource planning's Reports (M10 spec §7.2): utilization per person, team and job role over a period, from the core's
 * utilization by week (a quarter at most) or month, as a table and a heatmap whose cells write their percent; planned
 * hours per project and per client, counted as budgets count them; and a CSV file of each.
 */
import type { Schemas, Utilization } from '@open-scheduler/core';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../src/api/products-schema';
import { type PlanRow, planningOf } from '../src/products/planning/data';
import {
  clientLines,
  clientsCsv,
  planningPeriod,
  projectLines,
  projectsCsv,
  stepOf,
  utilizationCsv,
  utilizationLines,
} from '../src/products/planning/reports';
import { choose, chosen, mouse, setDay } from './controls';
import { type Handler, json, refused } from './fake-api';
import {
  APOLLO,
  BOREALIS,
  COSMOS,
  expectPlanningWords,
  OPEN_ROLE,
  PLAN_STATE,
  PLANNER,
  PLANNING_ZONE,
  planningWorld,
} from './planning';
import { renderApp } from './render';

const downloads: { blob: Blob; name: string }[] = [];
vi.mock('@open-scheduler/elements/plugins', async (original) => ({
  ...(await original<object>()),
  saveDownload: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));
vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

type Value = Schemas['UtilizationValueOut'];
type HoursOut = components['schemas']['open_scheduler_products__planning__hours__HoursOut'];

/** A bucket `available` hours to give, `booked` of them planned, `tentative` of those tentatively. */
const working = (available: number, booked: number, tentative = 0): Value => ({
  state: 'working',
  present: available,
  available,
  booked,
  ratio: booked / available,
  peak: null,
  tentative,
});
const AWAY: Value = { state: 'away', present: 0, available: 0, booked: 0, ratio: null, peak: 8, tentative: 0 };
const OFF: Value = { state: 'off', present: 0, available: 0, booked: 0, ratio: null, peak: null, tentative: 0 };

/** March 2027's weeks from Monday, the last one cut at the month's end; Berlin's clocks go forward on the 28th. */
const MARCH_WEEKS = ['2027-03-01', '2027-03-08', '2027-03-15', '2027-03-22', '2027-03-29'];
const MARCH_END = '2027-04-01';
const instant = (day: string) => `${day}T00:00:00${day > '2027-03-28' ? '+02:00' : '+01:00'}`;
const ends = (days: readonly string[], end: string) => [...days.slice(1), end];

function utilizationOut(values: Record<string, Value[]>, days = MARCH_WEEKS, end = MARCH_END): Utilization {
  const until = ends(days, end);
  return {
    step: 'week',
    time_zone: PLANNING_ZONE,
    buckets: days.map((day, index) => ({ start: instant(day), end: instant(until[index] ?? end) })),
    resources: Object.entries(values).map(([id, list]) => ({
      resource_id: id,
      capacity: id === 'p-ben' ? 4 : 8,
      capacity_unit: 'h/day',
      capacity_unit_texts: {},
      values: list,
    })),
  };
}

/**
 * Alice: nothing, 95%, 110% (over), away, off; Ben: half his weeks half planned, all of it tentative; Cleo nothing;
 * Dan a week half planned; the open role, which isn't a person, full in the middle.
 */
const MARCH: Record<string, Value[]> = {
  'p-alice': [working(40, 0), working(40, 38), working(40, 44), AWAY, OFF],
  'p-ben': [working(20, 0), working(20, 10, 10), working(20, 10, 10), working(20, 0), working(12, 0)],
  'p-cleo': [working(40, 0), working(40, 0), working(40, 0), working(40, 0), working(24, 0)],
  'p-dan': [working(40, 0), working(40, 20), working(40, 0), working(40, 0), working(24, 0)],
  [OPEN_ROLE.id]: [working(40, 0), working(40, 0), working(40, 40), working(40, 40), working(24, 0)],
};

function hoursOut(projects: Record<string, [number[], number[]]>, days = MARCH_WEEKS, end = MARCH_END): HoursOut {
  const until = ends(days, end);
  return {
    step: 'week',
    time_zone: PLANNING_ZONE,
    week_start: 1,
    buckets: days.map((day, index) => ({ start: day, end: until[index] ?? end })),
    projects: Object.entries(projects).map(([id, [hours, tentative]]) => ({ project_id: id, hours, tentative })),
    people: [],
  };
}

/** Apollo 178 h, Borealis 20 h all tentative, Cosmos 8 h. */
const MARCH_HOURS: Record<string, [number[], number[]]> = {
  [APOLLO.id]: [
    [0, 50, 64, 64, 0],
    [0, 0, 0, 0, 0],
  ],
  [BOREALIS.id]: [
    [0, 10, 10, 0, 0],
    [0, 10, 10, 0, 0],
  ],
  [COSMOS.id]: [
    [0, 8, 0, 0, 0],
    [0, 0, 0, 0, 0],
  ],
};

function world(
  options: {
    language?: 'en' | 'de';
    can?: Partial<typeof PLAN_STATE.can>;
    utilization?: Handler;
    hours?: Handler;
  } = {},
) {
  return planningWorld({
    held: PLANNER,
    ...(options.language ? { language: options.language } : {}),
    ...(options.can ? { can: options.can } : {}),
    more: {
      'GET /api/v1/workspaces/{workspace_id}/utilization': options.utilization ?? (() => json(utilizationOut(MARCH))),
      'GET /api/v1/plugins/products/planning/hours': options.hours ?? (() => json(hoursOut(MARCH_HOURS))),
    },
  });
}

const reads = (api: ReturnType<typeof world>, tail: string) =>
  api.requests.filter((request) => request.path.endsWith(tail)).map((request) => Object.fromEntries(request.query));

/** Each body row's cells' texts, its header cell first. */
const rowsOf = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

const table = (name: string) => screen.findByRole('table', { name });

beforeEach(() => {
  // Wednesday, March 10, 2027, in Berlin.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-10T09:00:00Z') });
  downloads.length = 0;
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

// --- The period and its buckets -------------------------------------------------------------------------------------

describe('planningPeriod', () => {
  it('has the whole next month and quarter, over the year’s end too', () => {
    expect(planningPeriod('nextMonth', '2027-03-10')).toEqual({ first: '2027-04-01', last: '2027-04-30' });
    expect(planningPeriod('nextMonth', '2027-01-31')).toEqual({ first: '2027-02-01', last: '2027-02-28' });
    expect(planningPeriod('nextMonth', '2026-12-31')).toEqual({ first: '2027-01-01', last: '2027-01-31' });
    expect(planningPeriod('nextQuarter', '2027-03-10')).toEqual({ first: '2027-04-01', last: '2027-06-30' });
    expect(planningPeriod('nextQuarter', '2026-10-01')).toEqual({ first: '2027-01-01', last: '2027-03-31' });
  });

  it('gives this month, quarter and year whole: a plan looks ahead', () => {
    expect(planningPeriod('thisMonth', '2027-03-10')).toEqual({ first: '2027-03-01', last: '2027-03-31' });
    expect(planningPeriod('thisMonth', '2028-02-29')).toEqual({ first: '2028-02-01', last: '2028-02-29' });
    expect(planningPeriod('thisQuarter', '2027-03-10')).toEqual({ first: '2027-01-01', last: '2027-03-31' });
    expect(planningPeriod('thisQuarter', '2026-12-31')).toEqual({ first: '2026-10-01', last: '2026-12-31' });
    expect(planningPeriod('thisYear', '2027-03-10')).toEqual({ first: '2027-01-01', last: '2027-12-31' });
  });

  it('gives last month and last quarter whole, as Equipment does', () => {
    expect(planningPeriod('lastMonth', '2027-03-10')).toEqual({ first: '2027-02-01', last: '2027-02-28' });
    expect(planningPeriod('lastMonth', '2027-01-15')).toEqual({ first: '2026-12-01', last: '2026-12-31' });
    expect(planningPeriod('lastQuarter', '2027-03-10')).toEqual({ first: '2026-10-01', last: '2026-12-31' });
  });
});

describe('stepOf', () => {
  it('reads weeks up to a quarter, months beyond', () => {
    expect(stepOf({ first: '2027-03-01', last: '2027-03-31' })).toBe('week');
    // The longest quarter: 92 days.
    expect(stepOf({ first: '2026-07-01', last: '2026-09-30' })).toBe('week');
    expect(stepOf({ first: '2026-07-01', last: '2026-10-01' })).toBe('month');
    expect(stepOf({ first: '2027-01-01', last: '2027-12-31' })).toBe('month');
  });
});

// --- Utilization ----------------------------------------------------------------------------------------------------

const PLAN = planningOf(PLAN_STATE);

function row(id: string, name: string, team: string | null, jobRole: string | null, more: Partial<PlanRow> = {}) {
  return {
    id,
    name,
    kind: 'person',
    capacity: 8,
    team,
    jobRole,
    skills: [],
    location: null,
    userId: null,
    activeUntil: null,
    ...more,
  } satisfies PlanRow;
}

const ROWS: PlanRow[] = [
  row('p-alice', 'Alice', 'Engineering', 'Engineer'),
  row('p-ben', 'Ben', 'Engineering', 'Engineer', { capacity: 4 }),
  row('p-cleo', 'Cleo', 'Sales', 'Sales lead'),
  row('p-dan', 'Dan', 'Design', 'Designer'),
  { ...row(OPEN_ROLE.id, OPEN_ROLE.name, null, null), kind: 'role' },
];

const ratios = (values: readonly Value[]) => values.map((value) => (value.ratio === null ? value.state : value.ratio));

describe('utilizationLines', () => {
  it('gives each person their buckets and the period’s booked over available, open roles left out', () => {
    const lines = utilizationLines(utilizationOut(MARCH), ROWS, 'people', '2027-03-01', 'en');
    expect(lines.map((line) => line.name)).toEqual(['Alice', 'Ben', 'Cleo', 'Dan']);
    const [alice, ben] = lines;
    expect(alice?.team).toBe('Engineering');
    expect(alice?.jobRole).toBe('Engineer');
    expect(ratios(alice?.values ?? [])).toEqual([0, 0.95, 1.1, 'away', 'off']);
    expect(alice?.total.ratio).toBeCloseTo(82 / 120);
    expect(alice?.over).toBe(1);
    expect(ben?.total.ratio).toBeCloseTo(20 / 92);
    expect(ben?.total.tentative).toBe(20);
  });

  it('adds a team up as its people’s booked over their available, bucket by bucket', () => {
    const lines = utilizationLines(utilizationOut(MARCH), ROWS, 'teams', '2027-03-01', 'en');
    expect(lines.map((line) => [line.name, line.people])).toEqual([
      ['Design', 1],
      ['Engineering', 2],
      ['Sales', 1],
    ]);
    const engineering = lines[1];
    // Alice's away and off weeks leave Ben's alone.
    expect(ratios(engineering?.values ?? [])).toEqual([0, 48 / 60, 54 / 60, 0, 0]);
    expect(engineering?.total.ratio).toBeCloseTo(102 / 212);
    expect(engineering?.over).toBe(0);
  });

  it('groups by job role, and puts those of none last', () => {
    const rows = [...ROWS, row('p-eve', 'Eve', null, null)];
    const values = { ...MARCH, 'p-eve': MARCH['p-cleo'] ?? [] };
    const lines = utilizationLines(utilizationOut(values), rows, 'jobRoles', '2027-03-01', 'en');
    expect(lines.map((line) => [line.name, line.people])).toEqual([
      ['Designer', 1],
      ['Engineer', 2],
      ['Sales lead', 1],
      [null, 1],
    ]);
  });

  it('leaves out who left before the period with nothing planned in it', () => {
    const rows = [
      ...ROWS,
      row('p-eve', 'Eve', 'Sales', 'Sales lead', { activeUntil: '2027-02-15' }),
      row('p-fay', 'Fay', 'Sales', 'Sales lead', { activeUntil: '2027-02-15' }),
    ];
    const values = { ...MARCH, 'p-eve': [OFF, OFF, OFF, OFF, OFF], 'p-fay': [working(40, 8), OFF, OFF, OFF, OFF] };
    const lines = utilizationLines(utilizationOut(values), rows, 'people', '2027-03-01', 'en');
    expect(lines.map((line) => line.name)).toEqual(['Alice', 'Ben', 'Cleo', 'Dan', 'Fay']);
  });
});

const t = (code: string, params?: Record<string, unknown>) =>
  ({
    'app.planning.reports.person': 'Person',
    'app.planning.reports.team': 'Team',
    'app.planning.reports.jobRole': 'Job role',
    'app.planning.reports.people': 'People',
    'app.planning.reports.noTeam': 'No team',
    'app.planning.reports.noJobRole': 'No job role',
    'app.planning.reports.utilizationPercent': 'Utilization (%)',
    'app.planning.reports.tentativePercent': 'Of which tentative (%)',
    'app.planning.reports.away': 'Away',
    'app.planning.reports.project': 'Project',
    'app.planning.reports.client': 'Client',
    'app.planning.reports.status': 'Status',
    'app.planning.reports.budgetHours': 'Budget (h)',
    'app.planning.reports.plannedHours': 'Planned (h)',
    'app.planning.reports.tentativeHours': 'Of which tentative (h)',
    'app.planning.reports.projects': 'Projects',
    'app.planning.shared.noClient': 'No client',
    'app.planning.shared.status.active': 'Active',
    'app.planning.shared.status.tentative': 'Tentative',
    'app.planning.shared.status.done': 'Done',
    'app.planning.reports.archivedStatus': `${String(params?.status)}, archived`,
  })[code] ?? code;

describe('utilizationCsv', () => {
  it('writes each person’s period and buckets in percent, away in words, guarding formulas', () => {
    const rows = [...ROWS, row('p-mal', '=HYPERLINK("x")', '@team', null)];
    const values = { ...MARCH, 'p-mal': MARCH['p-cleo'] ?? [] };
    const lines = utilizationLines(utilizationOut(values), rows, 'people', '2027-03-01', 'en');
    const csv = utilizationCsv(lines, MARCH_WEEKS, 'week', 'people', 'en', t);
    expect(csv.split('\r\n')).toEqual([
      'Person,Team,Job role,Utilization (%),Of which tentative (%),2027-03-01,2027-03-08,2027-03-15,2027-03-22,2027-03-29',
      // Sorted as the page sorts names: punctuation first.
      `"'=HYPERLINK(""x"")",'@team,,0,,0,0,0,0,0`,
      'Alice,Engineering,Engineer,68.3,0,0,95,110,Away,',
      'Ben,Engineering,Engineer,21.7,100,0,50,50,0,0',
      'Cleo,Sales,Sales lead,0,,0,0,0,0,0',
      'Dan,Design,Designer,10.9,0,0,50,0,0,0',
      '',
    ]);
  });

  it('writes a group’s count and months, for a German spreadsheet', () => {
    const lines = utilizationLines(utilizationOut(MARCH), ROWS, 'teams', '2027-03-01', 'de');
    const csv = utilizationCsv(lines, MARCH_WEEKS, 'month', 'teams', 'de', t);
    expect(csv.split('\r\n').slice(0, 3)).toEqual([
      'Team;People;Utilization (%);Of which tentative (%);2027-03;2027-03;2027-03;2027-03;2027-03',
      'Design;1;10,9;0;0;50;0;0;0',
      'Engineering;2;48,1;19,6;0;80;90;0;0',
    ]);
  });
});

// --- Planned hours --------------------------------------------------------------------------------------------------

describe('projectLines and clientLines', () => {
  it('gives each project its hours and those of its client, those of none last', () => {
    const projects = projectLines(hoursOut(MARCH_HOURS), PLAN);
    expect(
      projects.map((line) => [line.project.name, line.client?.name ?? null, line.total, line.tentativeTotal]),
    ).toEqual([
      ['Apollo', 'Acme', 178, 0],
      ['Borealis', 'Globex', 20, 20],
      ['Cosmos', null, 8, 0],
    ]);
    const clients = clientLines(projects, PLAN);
    expect(clients.map((line) => [line.client?.name ?? null, line.projects, line.total, line.hours])).toEqual([
      ['Acme', 1, 178, [0, 50, 64, 64, 0]],
      ['Globex', 1, 20, [0, 10, 10, 0, 0]],
      [null, 1, 8, [0, 8, 0, 0, 0]],
    ]);
  });

  it('leaves out an archived project without hours, and a project the plan doesn’t know', () => {
    const plan = planningOf({
      ...PLAN_STATE,
      projects: PLAN_STATE.projects.map((project) =>
        project.booking_type_id === COSMOS.id ? { ...project, archived: true } : project,
      ),
    });
    const hours = hoursOut({
      ...MARCH_HOURS,
      [COSMOS.id]: [
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
      ],
      'bt-gone': [
        [1, 1, 1, 1, 1],
        [0, 0, 0, 0, 0],
      ],
    });
    expect(projectLines(hours, plan).map((line) => line.project.name)).toEqual(['Apollo', 'Borealis']);
  });

  it('writes both as CSV files, numbers with a decimal comma in German and names guarded', () => {
    const plan = planningOf({
      ...PLAN_STATE,
      clients: PLAN_STATE.clients.map((client) => (client.name === 'Acme' ? { ...client, name: '+Acme' } : client)),
    });
    const hours = hoursOut({
      ...MARCH_HOURS,
      [APOLLO.id]: [
        [0, 50.25, 64, 64, 0],
        [0, 0, 0, 0, 0],
      ],
    });
    const projects = projectLines(hours, plan);
    expect(projectsCsv(projects, MARCH_WEEKS, 'week', 'de', t).split('\r\n').slice(0, 3)).toEqual([
      'Project;Client;Status;Budget (h);Planned (h);Of which tentative (h);2027-03-01;2027-03-08;2027-03-15;2027-03-22;2027-03-29',
      "Apollo;'+Acme;Active;200;178,25;0;0;50,25;64;64;0",
      'Borealis;Globex;Tentative;120;20;20;0;10;10;0;0',
    ]);
    expect(clientsCsv(clientLines(projects, plan), MARCH_WEEKS, 'week', 'en', t).split('\r\n')).toEqual([
      'Client,Projects,Planned (h),Of which tentative (h),2027-03-01,2027-03-08,2027-03-15,2027-03-22,2027-03-29',
      "'+Acme,1,178.25,0,0,50.25,64,64,0",
      'Globex,1,20,20,0,10,10,0,0',
      'No client,1,8,0,0,8,0,0,0',
      '',
    ]);
  });
});

// --- The page -------------------------------------------------------------------------------------------------------

describe('the Reports page', () => {
  it('reads this month by week in the plan’s zone, its utilization and its planned hours', async () => {
    const api = world();
    renderApp('/o/a/planning/reports', api);
    await table('Utilization by week');
    expect(reads(api, '/utilization')).toEqual([
      { from: '2027-02-28T23:00:00.000Z', to: '2027-03-31T22:00:00.000Z', step: 'week', week_start: '1' },
    ]);
    expect(reads(api, '/planning/hours')).toEqual([{ from: '2027-03-01', to: '2027-04-01', step: 'week' }]);
    expect(screen.getByText('Mar 1 – 31, 2027')).toBeTruthy();
  });

  it('offers what comes after what was, and reads the next quarter by week', async () => {
    const api = world();
    renderApp('/o/a/planning/reports', api);
    await table('Utilization by week');
    const period = screen.getByLabelText('Period') as HTMLSelectElement;
    expect([...period.options].map((option) => option.text)).toEqual([
      'This month',
      'Last month',
      'This quarter',
      'Last quarter',
      'This year',
      'Next month',
      'Next quarter',
      'Other dates',
    ]);
    await choose(period, 'Next quarter');
    await waitFor(() =>
      expect(reads(api, '/planning/hours')[1]).toEqual({ from: '2027-04-01', to: '2027-07-01', step: 'week' }),
    );
    expect(screen.getByText('Apr 1 – Jun 30, 2027')).toBeTruthy();
  });

  it('reads a year by month', async () => {
    const api = world();
    renderApp('/o/a/planning/reports', api);
    await table('Utilization by week');
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'thisYear' } });
    await waitFor(() => expect(reads(api, '/utilization')).toHaveLength(2));
    expect(reads(api, '/utilization')[1]).toEqual({
      from: '2026-12-31T23:00:00.000Z',
      to: '2027-12-31T23:00:00.000Z',
      step: 'month',
      week_start: '1',
    });
    await waitFor(() =>
      expect(reads(api, '/planning/hours')[1]).toEqual({ from: '2027-01-01', to: '2028-01-01', step: 'month' }),
    );
  });

  it('says what keeps other dates from being read, and reads nothing then', async () => {
    const api = world();
    renderApp('/o/a/planning/reports', api);
    await table('Utilization by week');
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2028-06-30' } });
    expect(await screen.findByText('At most 400 days at a time.')).toBeTruthy();
    expect(screen.getByLabelText('Last day').getAttribute('aria-invalid')).toBe('true');
    expect(reads(api, '/utilization')).toHaveLength(1);
  });

  it('draws the heatmap: each cell’s percent written in it, its level beside it, over 100% marked', async () => {
    renderApp('/o/a/planning/reports', world());
    const heatmap = await table('Utilization by week');
    const header = within(heatmap)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(header).toEqual(['Person', 'Mar 1', 'Mar 8', 'Mar 15', 'Mar 22', 'Mar 29']);
    expect(rowsOf(heatmap).map((cells) => cells[0])).toEqual(['Alice', 'Ben', 'Cleo', 'Dan']);
    const alice = within(heatmap).getByRole('rowheader', { name: 'Alice' }).closest('tr') as HTMLElement;
    const cells = [...alice.querySelectorAll('td')];
    expect(cells.map((cell) => cell.textContent)).toEqual(['0%', '95%', '110% Over 100%', 'Away', '–No working time']);
    expect(cells.map((cell) => cell.dataset.level)).toEqual(['calm', 'full', 'over', 'away', 'off']);
  });

  it('with a mouse: other dates typed part by part, and the grouping from its list', async () => {
    mouse();
    const api = world();
    renderApp('/o/a/planning/reports', api);
    await table('Utilization by week');
    await choose(screen.getByLabelText('Period'), 'Other dates');
    await setDay(screen.getByLabelText('First day'), '2027-03-08');
    await setDay(screen.getByLabelText('Last day'), '2027-03-21');
    await waitFor(() =>
      expect(reads(api, '/planning/hours').at(-1)).toEqual({ from: '2027-03-08', to: '2027-03-22', step: 'week' }),
    );
    await choose(screen.getByLabelText('Utilization per'), 'Team');
    expect(await table('Utilization per team')).toBeTruthy();
    expect(chosen(screen.getByLabelText('Utilization per'))).toBe('Team');
  });

  it('lists each person’s period, and each team’s or job role’s on choosing it', async () => {
    renderApp('/o/a/planning/reports', world());
    expect(rowsOf(await table('Utilization per person'))).toEqual([
      ['Alice', 'Engineering', 'Engineer', '68%', '0%', 'In 1 week of 5'],
      ['Ben', 'Engineering', 'Engineer', '22%', '100%', 'In no week'],
      ['Cleo', 'Sales', 'Sales lead', '0%', '–', 'In no week'],
      ['Dan', 'Design', 'Designer', '11%', '0%', 'In no week'],
    ]);
    fireEvent.change(screen.getByLabelText('Utilization per'), { target: { value: 'teams' } });
    expect(rowsOf(await table('Utilization per team'))).toEqual([
      ['Design', '1', '11%', '0%', 'In no week'],
      ['Engineering', '2', '48%', '20%', 'In no week'],
      ['Sales', '1', '0%', '–', 'In no week'],
    ]);
    const heatmap = screen.getByRole('table', { name: 'Utilization by week' });
    expect(within(heatmap).getAllByRole('columnheader')[0]?.textContent).toBe('Team');
    fireEvent.change(screen.getByLabelText('Utilization per'), { target: { value: 'jobRoles' } });
    expect(rowsOf(await table('Utilization per job role')).map((cells) => cells[0])).toEqual([
      'Designer',
      'Engineer',
      'Sales lead',
    ]);
  });

  it('keeps the period and the grouping in its address', async () => {
    const { location } = renderApp('/o/a/planning/reports', world());
    await table('Utilization per person');
    fireEvent.change(screen.getByLabelText('Utilization per'), { target: { value: 'teams' } });
    await waitFor(() => expect(location()).toBe('/o/a/planning/reports?grouping=teams'));
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'nextQuarter' } });
    await waitFor(() => expect(location()).toBe('/o/a/planning/reports?grouping=teams&period=nextQuarter'));
    cleanup();
    const api = world();
    renderApp('/o/a/planning/reports?grouping=teams&period=nextQuarter', api);
    await waitFor(() =>
      expect(reads(api, '/planning/hours')).toEqual([{ from: '2027-04-01', to: '2027-07-01', step: 'week' }]),
    );
    expect((screen.getByLabelText('Utilization per') as HTMLSelectElement).value).toBe('teams');
  });

  it('starts as ever with an address that says nothing', async () => {
    const api = world();
    const { location } = renderApp('/o/a/planning/reports?grouping=gone&period=lastYear', api);
    expect(rowsOf(await table('Utilization per person')).map(([name]) => name)).toEqual([
      'Alice',
      'Ben',
      'Cleo',
      'Dan',
    ]);
    expect((screen.getByLabelText('Period') as HTMLSelectElement).value).toBe('thisMonth');
    // What the page starts with isn't written.
    fireEvent.change(screen.getByLabelText('Utilization per'), { target: { value: 'teams' } });
    fireEvent.change(screen.getByLabelText('Utilization per'), { target: { value: 'people' } });
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'nextMonth' } });
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'thisMonth' } });
    await waitFor(() => expect(location()).toBe('/o/a/planning/reports'));
  });

  it('lists planned hours per project and per client, and says leave isn’t subtracted', async () => {
    renderApp('/o/a/planning/reports', world());
    expect(rowsOf(await table('Planned hours per project'))).toEqual([
      ['Apollo', 'Acme', 'Active', '200 h', '178 h', '0 h'],
      ['Borealis', 'Globex', 'Tentative', '120 h', '20 h', '20 h'],
      ['Cosmos', 'No client', 'Active', '80 h', '8 h', '0 h'],
    ]);
    expect(screen.getByRole('link', { name: 'Apollo' }).getAttribute('href')).toBe(
      `/o/a/planning/projects?project=${APOLLO.id}`,
    );
    expect(rowsOf(await table('Planned hours per client'))).toEqual([
      ['Acme', '1', '178 h', '0 h'],
      ['Globex', '1', '20 h', '20 h'],
      ['No client', '1', '8 h', '0 h'],
    ]);
    expect(screen.getByText(/leave isn’t subtracted/)).toBeTruthy();
  });

  it('downloads each as a CSV file named for the period', async () => {
    renderApp('/o/a/planning/reports', world());
    await table('Planned hours per client');
    fireEvent.click(await screen.findByRole('button', { name: 'Utilization as CSV' })); // a read of its own
    fireEvent.click(screen.getByRole('button', { name: 'Projects as CSV' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clients as CSV' }));
    expect(downloads.map((item) => item.name)).toEqual([
      'planning-utilization-2027-03-01-2027-03-31.csv',
      'planning-projects-2027-03-01-2027-03-31.csv',
      'planning-clients-2027-03-01-2027-03-31.csv',
    ]);
    const [utilization, projects] = await Promise.all(downloads.map((item) => item.blob.text()));
    expect(utilization?.split('\r\n')[1]).toBe('Alice,Engineering,Engineer,68.3,0,0,95,110,Away,');
    expect(projects?.split('\r\n')[1]).toBe('Apollo,Acme,Active,200,178,0,0,50,64,64,0');
  });

  it('offers no file beside a read that failed, not even of what was read before', async () => {
    let fails = false;
    renderApp(
      '/o/a/planning/reports',
      world({
        utilization: () => (fails ? refused(404, 'products.not_a_project') : json(utilizationOut(MARCH))),
      }),
    );
    expect(await screen.findByRole('button', { name: 'Utilization as CSV' })).toBeTruthy();
    fails = true;
    for (const period of ['thisYear', 'thisMonth']) {
      fireEvent.change(screen.getByLabelText('Period'), { target: { value: period } });
      expect(await screen.findByText('There’s no such project.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Utilization as CSV' }), period).toBeNull();
    }
  });

  it('says a refused read as a sentence, and shows the other', async () => {
    renderApp('/o/a/planning/reports', world({ hours: () => refused(404, 'products.not_a_project') }));
    expect(await screen.findByText('There’s no such project.')).toBeTruthy();
    expect(await table('Utilization by week')).toBeTruthy();
  });

  it('says so to someone the plan doesn’t take for a planner, and reads nothing', async () => {
    const api = world({ can: { plan: false, roles: false, reports: false } });
    renderApp('/o/a/planning/reports', api);
    expect(await screen.findByText('Only the plan’s planners see its reports.')).toBeTruthy();
    expect(reads(api, '/utilization')).toEqual([]);
  });

  it('calls planners “Planer” in German', async () => {
    renderApp('/o/a/planning/reports', world({ language: 'de', can: { plan: false, roles: false, reports: false } }));
    expect(await screen.findByText('Die Berichte der Planung sehen nur ihre Planer.')).toBeTruthy();
  });

  it.each(['en', 'de'] as const)('never says the engine’s words (%s)', async (language) => {
    renderApp('/o/a/planning/reports', world({ language }));
    await screen.findAllByRole('table');
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    expectPlanningWords(document.body, language);
  });

  it('speaks German', async () => {
    renderApp('/o/a/planning/reports', world({ language: 'de' }));
    const heatmap = await table('Auslastung nach Woche');
    const alice = within(heatmap).getByRole('rowheader', { name: 'Alice' }).closest('tr') as HTMLElement;
    expect([...alice.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual([
      '0\u00a0%',
      '95\u00a0%',
      '110\u00a0% Über 100\u00a0%',
      'Abwesend',
      '–Keine Arbeitszeit',
    ]);
    expect(within(heatmap).getAllByRole('columnheader')[1]?.textContent).toBe('1. März');
  });
});
