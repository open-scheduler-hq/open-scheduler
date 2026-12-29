/**
 * A project's page in Resource planning (M10 spec §7.2): what it is, who's on it, the hours planned on it by week
 * against its budget, the budget's used and left from its balance, the range it shows (at most 400 days, the balance
 * counting all of it), and, for planners, editing and archiving it.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { balanceOut, bookingTypeOut } from './admin';
import { wayBack } from './back';
import { type FakeRequest, json, refused } from './fake-api';
import {
  APOLLO,
  APOLLO_BUDGET,
  allocation,
  COSMOS,
  expectPlanningWords,
  MEMBER,
  midnight,
  PLAN_STATE,
  PLANNER,
  PLANNING_WORKSPACE,
  PLANNING_ZONE,
  type PlanningOut,
  type PlanningWorld,
  type ProjectOut,
  planningWorld,
  projectOut,
} from './planning';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const PROJECTS = '/o/a/planning/projects';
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

const HOURS_PATH = '/api/v1/plugins/products/planning/hours';

/** Apollo's planned hours as `GET /planning/hours?project=` answers: two weeks, and its people's. */
function hours(request: FakeRequest) {
  return json({
    step: 'week',
    time_zone: PLANNING_ZONE,
    week_start: 1,
    buckets: [
      { start: '2027-03-08', end: '2027-03-15' },
      { start: '2027-03-15', end: '2027-03-22' },
    ],
    projects: [{ project_id: request.query.get('project'), hours: [50, 40], tentative: [0, 8] }],
    people: [
      { resource_id: 'p-alice', hours: [30, 0], tentative: [0, 0] },
      { resource_id: 'p-dan', hours: [20, 0], tentative: [0, 0] },
      { resource_id: 'r-designer', hours: [0, 40], tentative: [0, 8] },
    ],
  });
}

interface Options {
  held?: string[];
  language?: 'en' | 'de';
  plan?: Partial<PlanningOut>;
  balance?: Partial<ReturnType<typeof balanceOut>>;
  more?: PlanningWorld['more'];
}

function world(options: Options = {}) {
  let reads = 0;
  const api = planningWorld({
    held: options.held ?? MEMBER,
    language: options.language,
    plan: options.plan,
    more: {
      [`GET ${HOURS_PATH}`]: hours,
      'GET /api/v1/quotas/{quota_id}/balances': () =>
        json({
          items: [balanceOut(PLANNING_WORKSPACE, { allowance: 200, used: 150, remaining: 50, ...options.balance })],
          next_cursor: null,
        }),
      'GET /api/v1/plugins/products/planning': () => {
        reads += 1;
        return json({ ...PLAN_STATE, ...(options.held === PLANNER ? {} : { can: MEMBER_CAN }), ...options.plan });
      },
      ...options.more,
    },
  });
  return Object.assign(api, { planReads: () => reads });
}

const MEMBER_CAN = { plan: false, roles: false, reports: false };

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const reads = (api: ReturnType<typeof world>, path: string) =>
  api.requests.filter((request) => request.method === 'GET' && request.path === path);
const patches = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method === 'PATCH').map((request) => [request.path, request.body]);
const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
const weekRow = (start: string) => document.querySelector<HTMLElement>(`tr[data-row="${start}"]`);
const weekCell = (start: string, label: string) =>
  weekRow(start)?.querySelector(`td[data-label="${label}"]`)?.textContent ?? null;
const personRow = (id: string) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`);

/** Its page; one that isn't there, or isn't read yet, has the list's title. */
async function open(id: string, api = world()) {
  const view = renderApp(`${PROJECTS}?project=${id}`, api);
  await screen.findByRole('heading', { level: 1 });
  await loaded();
  return view;
}

/** Apollo with other dates. */
const apollo = (more: Partial<ProjectOut>): Partial<PlanningOut> => ({
  projects: [projectOut(APOLLO, 'c-acme', APOLLO_BUDGET, more), ...PLAN_STATE.projects.slice(1)],
});

describe('a project’s page', () => {
  it('says what the project is', async () => {
    await open('bt-apollo');
    const title = screen.getByRole('heading', { level: 1 });
    expect(title.textContent).toBe('Apollo');
    expect(title.querySelector<HTMLElement>('[aria-hidden="true"]')?.style.backgroundColor).toBe(APOLLO.color);
    await waitFor(() => expect(document.title).toBe('Apollo · Open Scheduler'));
    const details = document.querySelector('main dl')?.textContent ?? '';
    expect(details).toContain('Acme');
    expect(details).toContain('Active');
    expect(details).toContain('Jan 4, 2027 – Jun 30, 2027');
    expect(details).toContain('200 h');
    expect(wayBack('Back to Projects')).toBe(PROJECTS);
  });

  it('shows the budget’s used and left from its balance', async () => {
    const api = world();
    await open('bt-apollo', api);
    expect(await screen.findByText('150 h used of 200 h, 50 h left.')).toBeTruthy();
    expect(reads(api, `/api/v1/quotas/${APOLLO_BUDGET.id}/balances`)).toHaveLength(1);
  });

  it('counts the hours still waiting once: the balance’s used holds them', async () => {
    await open('bt-apollo', world({ balance: { used: 150, requested: 20, remaining: 50 } }));
    expect(await screen.findByText('150 h used of 200 h, 50 h left.')).toBeTruthy();
  });

  it('says by how much the budget is gone over', async () => {
    await open('bt-apollo', world({ balance: { used: 230, requested: 10, remaining: -30 } }));
    expect(await screen.findByText('230 h used of 200 h: 30 h over the budget.')).toBeTruthy();
  });

  it('says only what is used of a budget that sets no hours', async () => {
    const api = world({
      plan: apollo({ budget: { quota_id: APOLLO_BUDGET.id, hours: null } }),
      balance: { allowance: null, granted: 0, used: 30, requested: 5, remaining: -30 },
    });
    await open('bt-apollo', api);
    expect(await screen.findByText('30 h used.')).toBeTruthy();
    expect(screen.queryByText(/ over the budget| h left/)).toBeNull();
  });

  it('says used of the hours granted to a budget without its own', async () => {
    const api = world({
      plan: apollo({ budget: { quota_id: APOLLO_BUDGET.id, hours: null } }),
      balance: { allowance: null, granted: 100, used: 30, remaining: 70 },
    });
    await open('bt-apollo', api);
    expect(await screen.findByText('30 h used of 100 h, 70 h left.')).toBeTruthy();
  });

  it('says a project has no budget, and reads no balance', async () => {
    const api = world({ plan: { projects: [projectOut(COSMOS, null, null)] } });
    await open('bt-cosmos', api);
    expect(document.querySelector('main dl')?.textContent).toContain('No budget');
    expect(api.requests.filter((request) => request.path.endsWith('/balances'))).toEqual([]);
  });

  it('shows the hours planned by week against the budget, over the project’s days', async () => {
    const api = world();
    await open('bt-apollo', api);
    const [read] = reads(api, HOURS_PATH);
    expect(read?.query.get('project')).toBe('bt-apollo');
    expect(read?.query.get('from')).toBe('2027-01-04');
    expect(read?.query.get('to')).toBe('2027-07-01');
    expect(read?.query.get('step')).toBe('week');
    expect(screen.getByText('From Jan 4, 2027 to Jun 30, 2027.')).toBeTruthy();
    expect(
      screen.getByText(
        'Hours are counted on each person’s working days, without public holidays. Leave isn’t subtracted.',
      ),
    ).toBeTruthy();
    expect(weekCell('2027-03-08', 'Week')).toBe('Mar 8, 2027');
    expect(weekCell('2027-03-08', 'Planned')).toBe('50 h');
    expect(weekCell('2027-03-15', 'Planned')).toBe('40 h');
    expect(weekCell('2027-03-15', 'Of which tentative')).toBe('8 h');
    // Every week it was answered for has hours: nothing to say of the others.
    expect(screen.queryByText(/No hours planned/)).toBeNull();
  });

  it('lists only the weeks with hours, and says the others in one line', async () => {
    // A project without days shows 38 weeks; two of them have hours.
    const sparse = (request: FakeRequest) => {
      const from = request.query.get('from') ?? '';
      const to = request.query.get('to') ?? '';
      const buckets: { start: string; end: string }[] = [];
      for (let day = Date.parse(`${from}T00:00:00Z`); day < Date.parse(`${to}T00:00:00Z`); day += 7 * 86_400_000) {
        const start = new Date(day).toISOString().slice(0, 10);
        buckets.push({ start, end: new Date(day + 7 * 86_400_000).toISOString().slice(0, 10) });
      }
      const planned = buckets.map((bucket) => ({ '2027-03-08': 50, '2027-03-15': 40 })[bucket.start] ?? 0);
      return json({
        step: 'week',
        time_zone: PLANNING_ZONE,
        week_start: 1,
        buckets,
        projects: [{ project_id: request.query.get('project'), hours: planned, tentative: buckets.map(() => 0) }],
        people: [],
      });
    };
    await open('bt-cosmos', world({ more: { [`GET ${HOURS_PATH}`]: sparse } }));
    await waitFor(() => expect(weekRow('2027-03-08')).not.toBeNull());
    const table = weekRow('2027-03-08')?.closest('table');
    expect([...(table?.querySelectorAll('tbody tr') ?? [])].map((row) => row.getAttribute('data-row'))).toEqual([
      '2027-03-08',
      '2027-03-15',
    ]);
    expect(screen.getByText('No hours planned in the other weeks from Dec 14, 2026 to Sep 5, 2027.')).toBeTruthy();
  });

  it('puts the link to all projects under the name, and who’s on it before the hours by week', async () => {
    await open('bt-apollo');
    const link = screen.getByRole('link', { name: 'Back to Projects' });
    const name = screen.getByRole('heading', { level: 1, name: 'Apollo' });
    expect(name.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(personRow('p-alice')).not.toBeNull());
    const page = within(screen.getByRole('main'));
    expect(page.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Who’s on it',
      'Hours by week',
    ]);
  });

  it('adds up no running total: it would restart at the range shown, beside the whole project’s used', async () => {
    await open('bt-apollo', world({ plan: apollo({ start: '2027-01-04', end: '2028-02-29' }) }));
    await waitFor(() => expect(weekRow('2027-03-08')).not.toBeNull());
    const headers = [...(weekRow('2027-03-08')?.closest('table')?.querySelectorAll('th') ?? [])];
    expect(headers.map((header) => header.textContent)).toEqual(['Week', 'Planned', 'Of which tentative']);
  });

  it('shows who’s on it, with their allocations and hours', async () => {
    const api = world();
    await open('bt-apollo', api);
    const [read] = reads(api, '/api/v1/bookings');
    expect(read?.query.get('workspace_id')).toBe(PLANNING_WORKSPACE);
    expect(read?.query.get('from')).toBe(midnight('2027-01-04'));
    expect(read?.query.get('to')).toBe('2027-06-30T22:00:00.000Z'); // summer time by then
    await waitFor(() => expect(personRow('p-alice')).not.toBeNull());
    expect(personRow('p-alice')?.textContent).toContain('Alice');
    expect(personRow('p-alice')?.textContent).toContain('Mar 8, 2027 – Mar 12, 2027, 6 h a day');
    expect(personRow('p-alice')?.textContent).toContain('30 h');
    // Alice's Cosmos isn't Apollo's.
    expect(personRow('p-alice')?.textContent).not.toContain('4 h a day');
    expect(personRow('p-dan')?.textContent).toContain('4 h a day');
    expect(personRow('p-ben')).toBeNull();
    const role = personRow('r-designer')?.textContent ?? '';
    expect(role).toContain('Senior designer');
    expect(role).toContain('Senior designer Open role'); // a space between the name and its chip
    expect(role).toContain('Mar 15, 2027 – Mar 26, 2027, 8 h a day');
    expect(role).toContain('40 h');
    // People first, by name; then the open roles.
    const order = [...document.querySelectorAll('tr[data-row^="p-"], tr[data-row^="r-"]')].map((row) =>
      row.getAttribute('data-row'),
    );
    expect(order).toEqual(['p-alice', 'p-dan', 'r-designer']);
  });

  it('shows at most 400 days of a longer project, says which, and the balance counts all of it', async () => {
    const api = world({ plan: apollo({ start: '2027-01-04', end: '2028-02-29' }) });
    await open('bt-apollo', api);
    const [read] = reads(api, HOURS_PATH);
    expect(read?.query.get('from')).toBe('2027-01-04');
    expect(read?.query.get('to')).toBe('2028-02-08');
    expect(
      screen.getByText(
        'From Jan 4, 2027 to Feb 7, 2028. That is only part of the project, which runs from Jan 4, 2027 to ' +
          'Feb 29, 2028. The hours used and left are those of the whole project.',
      ),
    ).toBeTruthy();
    expect(await screen.findByText('150 h used of 200 h, 50 h left.')).toBeTruthy();
  });

  it('shows the 400 days around now of a long project under way', async () => {
    const api = world({ plan: apollo({ start: '2026-01-05', end: '2028-12-31' }) });
    await open('bt-apollo', api);
    const [read] = reads(api, HOURS_PATH);
    // From twelve weeks before this week, for 400 days.
    expect(read?.query.get('from')).toBe('2026-12-14');
    expect(read?.query.get('to')).toBe('2028-01-18');
  });

  it('shows the last 400 days of a long project near its end', async () => {
    const api = world({ plan: apollo({ start: '2026-01-05', end: '2027-12-31' }) });
    await open('bt-apollo', api);
    const [read] = reads(api, HOURS_PATH);
    expect(read?.query.get('from')).toBe('2026-11-27');
    expect(read?.query.get('to')).toBe('2028-01-01');
  });

  it('shows a project without days from twelve weeks ago to half a year ahead', async () => {
    const api = world();
    await open('bt-cosmos', api);
    const [read] = reads(api, HOURS_PATH);
    expect(read?.query.get('from')).toBe('2026-12-14');
    expect(read?.query.get('to')).toBe('2027-09-06');
    expect(screen.getByText('From Dec 14, 2026 to Sep 5, 2027.')).toBeTruthy();
  });

  it('says when nothing and no one is planned in its range', async () => {
    const empty = () =>
      json({ step: 'week', time_zone: PLANNING_ZONE, week_start: 1, buckets: [], projects: [], people: [] });
    await open(
      'bt-cosmos',
      world({
        more: {
          [`GET ${HOURS_PATH}`]: empty,
          'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, allowed: {}, users: [] }),
        },
      }),
    );
    expect(screen.getByText('No hours planned from Dec 14, 2026 to Sep 5, 2027.')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Hours by week' })).toBeNull();
    expect(screen.getByText('No one is planned on it in this period.')).toBeTruthy();
  });

  it('says a project the plan doesn’t have doesn’t exist', async () => {
    await open('bt-nothing');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Projects');
    expect(screen.getByText('This project doesn’t exist.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Projects' })).toBeTruthy();
  });

  it('offers a team member no editing or archiving', async () => {
    await open('bt-apollo');
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive the project' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive the project' })).toBeNull();
  });

  it.each(['en', 'de'] as const)('says none of the engine’s words (%s)', async (language) => {
    renderApp(`${PROJECTS}?project=bt-apollo`, world({ held: PLANNER, language }));
    await waitFor(() => expect(personRow('p-alice')).not.toBeNull());
    await loaded();
    expectPlanningWords(document.body, language);
  });
});

describe('“New allocation” on a project’s page', () => {
  const nobody = () =>
    json({ step: 'week', time_zone: PLANNING_ZONE, week_start: 1, buckets: [], projects: [], people: [] });
  const buttons = () => screen.queryAllByRole('button', { name: 'New allocation' });

  it('plans a person on this project, and reads the page again', async () => {
    const saved = allocation('p-cleo', COSMOS.id, '2027-03-15', '2027-03-18', 4, { id: 'a-new' });
    const api = world({
      held: PLANNER,
      more: {
        'POST /api/v1/bookings': (request) =>
          json({ ...saved, warnings: [], usage: [] }, request.query.get('dry_run') === 'true' ? 200 : 201),
      },
    });
    await open('bt-cosmos', api);
    await waitFor(() => expect(buttons()).toHaveLength(1));
    fireEvent.click(buttons()[0] as HTMLElement);
    const dialog = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    expect((dialog.getByLabelText('Project') as HTMLSelectElement).value).toBe(COSMOS.id);
    fireEvent.change(dialog.getByLabelText('Person'), { target: { value: 'p-cleo' } });
    fireEvent.change(dialog.getByLabelText('First day'), { target: { value: '2027-03-15' } });
    fireEvent.change(dialog.getByLabelText('Last day'), { target: { value: '2027-03-17' } });
    const before = api.planReads();
    fireEvent.click(dialog.getByRole('button', { name: 'Allocate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Cleo is planned on Cosmos.')).toBeTruthy();
    await waitFor(() => expect(api.planReads()).toBe(before + 1));
  });

  it('says why it can’t yet when the people can’t be read, and reads them again', async () => {
    const api = world({ held: PLANNER, more: { 'GET /api/v1/resources': () => refused(500, 'internal') } });
    await open('bt-cosmos', api);
    expect(await screen.findByText(/^The people couldn’t be loaded, so you can’t plan anyone yet\./)).toBeTruthy();
    expect(buttons()).toHaveLength(0);
    const reads = () => api.requests.filter((request) => request.path === '/api/v1/resources').length;
    const before = reads();
    // The first one is the notice's, under the title.
    fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0] as HTMLElement);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('is the next step too where no one is planned on it', async () => {
    const api = world({
      held: PLANNER,
      more: {
        [`GET ${HOURS_PATH}`]: nobody,
        'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, allowed: {}, users: [] }),
      },
    });
    await open('bt-cosmos', api);
    const none = await screen.findByText('No one is planned on it in this period.');
    const next = within(none.parentElement as HTMLElement).getByRole('button', { name: 'New allocation' });
    fireEvent.click(next);
    const dialog = within(await screen.findByRole('dialog', { name: 'New allocation' }));
    expect((dialog.getByLabelText('Project') as HTMLSelectElement).value).toBe(COSMOS.id);
  });

  it('isn’t there for a team member, nor on a project that is archived or done', async () => {
    const empty = {
      [`GET ${HOURS_PATH}`]: nobody,
      'GET /api/v1/bookings': () => json({ items: [], next_cursor: null, allowed: {}, users: [] }),
    };
    const member = await open('bt-cosmos', world({ more: empty }));
    await screen.findByText('No one is planned on it in this period.');
    expect(buttons()).toEqual([]);
    member.unmount();
    for (const more of [{ archived: true }, { status: 'done' as const }]) {
      const plan = { projects: [projectOut(COSMOS, null, null, more)] };
      const view = await open('bt-cosmos', world({ held: PLANNER, plan, more: empty }));
      await screen.findByText('No one is planned on it in this period.');
      expect(buttons()).toEqual([]);
      view.unmount();
    }
  });
});

describe('editing a project', () => {
  const planner = (options: Options = {}) =>
    world({
      held: PLANNER,
      ...options,
      more: {
        'PATCH /api/v1/plugins/products/planning/projects/{booking_type_id}': () =>
          json(projectOut(APOLLO, 'c-acme', APOLLO_BUDGET)),
        ...options.more,
      },
    });

  /** Opens the page and its "Edit", and gives the dialog. */
  async function edit(api = planner()) {
    await open('bt-apollo', api);
    const opener = screen.getByRole('button', { name: 'Edit' });
    opener.focus();
    fireEvent.click(opener);
    return screen.findByRole('dialog', { name: 'Edit Apollo' });
  }

  it('shows the project in a dialog, and gives the focus back', async () => {
    const dialog = await edit();
    expect(input('Name').value).toBe('Apollo');
    expect(select('Client').value).toBe('c-acme');
    expect(select('Status').value).toBe('active');
    expect(input('First day').value).toBe('2027-01-04');
    expect(input('Last day').value).toBe('2027-06-30');
    expect(input('Budget in hours').value).toBe('200');
    expect(input('Color').value).toBe(APOLLO.color);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }));
  });

  it('sends only what changed, and reads the plan again', async () => {
    const api = planner();
    await edit(api);
    fireEvent.change(input('Name'), { target: { value: 'Apollo 2' } });
    fireEvent.change(select('Status'), { target: { value: 'done' } });
    fireEvent.change(select('Client'), { target: { value: '' } });
    fireEvent.change(input('Last day'), { target: { value: '' } });
    fireEvent.change(input('Budget in hours'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(patches(api)).toEqual([
      [
        '/api/v1/plugins/products/planning/projects/bt-apollo',
        { name: 'Apollo 2', client_id: null, status: 'done', end: null, budget_hours: null },
      ],
    ]);
    await waitFor(() => expect(api.planReads()).toBe(2));
  });

  it('sends a new budget and color', async () => {
    const api = planner();
    await edit(api);
    fireEvent.change(input('Budget in hours'), { target: { value: '250' } });
    fireEvent.change(input('Color'), { target: { value: '#112233' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(patches(api)[0]?.[1]).toEqual({ color: '#112233', budget_hours: 250 });
  });

  it('says when nothing changed, and sends nothing', async () => {
    const api = planner();
    await edit(api);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(patches(api)).toEqual([]);
  });

  it('says at the name that another project has it', async () => {
    const api = planner({
      more: {
        'PATCH /api/v1/plugins/products/planning/projects/{booking_type_id}': () =>
          refused(409, 'products.project_name_taken', { params: { name: 'Cosmos' } }),
      },
    });
    await edit(api);
    fireEvent.change(input('Name'), { target: { value: 'Cosmos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(input('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('A project named “Cosmos” exists already. Choose another name.')).toBeTruthy();
  });

  it('archives the project', async () => {
    const api = planner();
    await open('bt-apollo', api);
    expect(screen.getByText('An archived project takes no new allocations; its allocations stay.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Archive the project' }));
    expect(await screen.findByText('Archived.')).toBeTruthy();
    expect(patches(api)).toEqual([['/api/v1/plugins/products/planning/projects/bt-apollo', { archived: true }]]);
    await waitFor(() => expect(api.planReads()).toBe(2));
  });

  it('restores an archived project', async () => {
    const old = bookingTypeOut({ ...APOLLO, archived: true });
    const api = planner({ plan: { projects: [projectOut(old, 'c-acme', APOLLO_BUDGET)] } });
    await open('bt-apollo', api);
    expect(screen.getByText('This project is archived: it takes no new allocations.')).toBeTruthy();
    // Its status says so too, not what it was before.
    const status = screen.getByText('Status', { selector: 'dt' }).nextElementSibling;
    expect(status?.textContent).toBe('Archived');
    fireEvent.click(screen.getByRole('button', { name: 'Restore the project' }));
    expect(await screen.findByText('Restored.')).toBeTruthy();
    expect(patches(api)).toEqual([['/api/v1/plugins/products/planning/projects/bt-apollo', { archived: false }]]);
  });

  it('says what the server refused of archiving as a sentence', async () => {
    const api = planner({
      more: {
        'PATCH /api/v1/plugins/products/planning/projects/{booking_type_id}': () => refused(403, 'forbidden'),
      },
    });
    await open('bt-apollo', api);
    fireEvent.click(screen.getByRole('button', { name: 'Archive the project' }));
    expect(await screen.findByText('You don’t have permission to do that.')).toBeTruthy();
  });
});
