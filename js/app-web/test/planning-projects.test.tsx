/**
 * Resource planning's Projects (M10 spec §7.2): the list with each project's client, status, dates, budget and the
 * hours planned on it in the coming weeks, the archived ones apart, and New project in a dialog over it for planners,
 * which makes the project in one write.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookingTypeOut } from './admin';
import { choose, chosen, mouse, setDay } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import {
  ACME,
  COSMOS,
  expectPlanningWords,
  GLOBEX,
  MEMBER,
  PLAN_STATE,
  PLANNER,
  PLANNER_CAN,
  PLANNING_WORKSPACE,
  type PlanningOut,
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

/** Planned hours as `GET /planning/hours` answers: two weeks of each project's hours and tentative part. */
function hours(request: FakeRequest) {
  const first = request.query.get('from') ?? '';
  const second = new Date(Date.parse(`${first}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const third = new Date(Date.parse(`${first}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
  return json({
    step: 'week',
    time_zone: 'Europe/Berlin',
    week_start: 1,
    buckets: [
      { start: first, end: second },
      { start: second, end: third },
    ],
    projects: [
      { project_id: 'bt-apollo', hours: [60, 70], tentative: [0, 0] },
      { project_id: 'bt-borealis', hours: [10, 10], tentative: [10, 10] },
      { project_id: 'bt-cosmos', hours: [8, 0], tentative: [0, 0] },
    ],
    people: [],
  });
}

function world(options: Parameters<typeof planningWorld>[0] = {}) {
  return planningWorld({
    held: PLANNER,
    ...options,
    more: { 'GET /api/v1/plugins/products/planning/hours': hours, ...options.more },
  });
}

const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-row="${id}"]`);
const cell = (id: string, label: string) => row(id)?.querySelector(`td[data-label="${label}"]`)?.textContent ?? null;
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const writes = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method !== 'GET').map((request) => [request.method, request.path]);
const loaded = () => waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());

async function open(query = '', api = world()) {
  const view = renderApp(`${PROJECTS}${query}`, api);
  await screen.findByRole('heading', { level: 1, name: 'Projects' });
  await loaded();
  return view;
}

describe('the list', () => {
  it('shows each project’s client, status, dates, budget and planned hours', async () => {
    await open();
    expect(screen.getByRole('link', { name: 'Apollo' }).getAttribute('href')).toBe(`${PROJECTS}?project=bt-apollo`);
    expect(cell('bt-apollo', 'Client')).toBe('Acme');
    expect(cell('bt-apollo', 'Status')).toBe('Active');
    expect(cell('bt-apollo', 'Dates')).toBe('Jan 4, 2027 – Jun 30, 2027');
    expect(cell('bt-apollo', 'Budget')).toBe('200 h');
    expect(cell('bt-apollo', 'Planned')).toBe('130 h');
    expect(cell('bt-borealis', 'Client')).toBe('Globex');
    expect(cell('bt-borealis', 'Status')).toBe('Tentative');
    expect(cell('bt-borealis', 'Dates')).toBe('From Mar 1, 2027');
    expect(cell('bt-borealis', 'Planned')).toBe('20 h (20 h tentative)');
    expect(cell('bt-cosmos', 'Client')).toBe('No client');
    expect(cell('bt-cosmos', 'Dates')).toBe('No dates');
    expect(cell('bt-cosmos', 'Planned')).toBe('8 h');
  });

  it('counts the planned hours of the coming 13 weeks, and says so', async () => {
    const api = world();
    await open('', api);
    const [read] = api.requests.filter((request) => request.path === '/api/v1/plugins/products/planning/hours');
    expect(read?.query.get('from')).toBe('2027-03-08');
    expect(read?.query.get('to')).toBe('2027-06-07');
    expect(read?.query.get('step')).toBe('week');
    expect(read?.query.has('project')).toBe(false);
    expect(
      screen.getByText(
        'Planned: the hours allocated from Mar 8, 2027 to Jun 6, 2027. Hours are counted on each person’s working ' +
          'days, without public holidays. Leave isn’t subtracted.',
      ),
    ).toBeTruthy();
  });

  it('still lists the projects when the planned hours can’t be read, and says why', async () => {
    const api = world({
      more: { 'GET /api/v1/plugins/products/planning/hours': () => refused(403, 'forbidden') },
    });
    await open('', api);
    expect(screen.getByRole('link', { name: 'Apollo' })).toBeTruthy();
    expect(cell('bt-apollo', 'Budget')).toBe('200 h');
    expect(cell('bt-apollo', 'Planned')).toBe('');
    expect(cell('bt-cosmos', 'Planned')).toBe('');
    expect(screen.getByRole('alert').textContent).toBe('You don’t have permission to do that.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows a project without a budget, and one whose budget is left to the quota', async () => {
    const plan: Partial<PlanningOut> = {
      projects: [
        projectOut(COSMOS, null, null),
        {
          ...projectOut(COSMOS, null, null),
          booking_type_id: 'bt-other',
          name: 'Other',
          budget: { quota_id: 'q', hours: null },
        },
      ],
    };
    await open('', world({ plan }));
    expect(cell('bt-cosmos', 'Budget')).toBe('No budget');
    expect(cell('bt-other', 'Budget')).toBe('Set under Advanced');
  });

  it('lists the archived projects apart', async () => {
    const old = bookingTypeOut({ id: 'bt-old', name: 'Old', workspace_id: PLANNING_WORKSPACE, archived: true });
    await open('', world({ plan: { projects: [...PLAN_STATE.projects, projectOut(old, null, null)] } }));
    const archived = screen.getByRole('heading', { level: 2, name: 'Archived projects' });
    const list = archived.nextElementSibling as HTMLElement;
    expect(within(list).getByRole('link', { name: 'Old' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Old' })).toHaveLength(1);
    // Its state is that it's archived, whatever it was before.
    expect(cell('bt-old', 'Status')).toBe('Archived');
    expect(cell('bt-apollo', 'Status')).toBe('Active');
  });

  it('says when there are no projects', async () => {
    await open('', world({ plan: { projects: [] } }));
    expect(screen.getByText('There are no projects yet.')).toBeTruthy();
  });

  it('offers a planner the first project where the list would be, and a team member nothing', async () => {
    const view = await open('', world({ plan: { projects: [] } }));
    expect(screen.getByRole('link', { name: 'New project' }).getAttribute('href')).toBe(`${PROJECTS}?project=new`);
    view.unmount();
    await open('', world({ plan: { projects: [] }, held: MEMBER }));
    expect(screen.getByText('There are no projects yet.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New project' })).toBeNull();
  });

  it('offers New project to planners only', async () => {
    const view = await open();
    expect(screen.getByRole('link', { name: 'New project' }).getAttribute('href')).toBe(`${PROJECTS}?project=new`);
    view.unmount();
    await open('', world({ held: MEMBER }));
    expect(screen.getByRole('link', { name: 'Apollo' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New project' })).toBeNull();
  });

  it.each(['en', 'de'] as const)('says none of the engine’s words (%s)', async (language) => {
    renderApp(PROJECTS, world({ language }));
    await screen.findByRole('link', { name: 'Apollo' });
    await loaded();
    expectPlanningWords(document.body, language);
  });
});

describe('New project', () => {
  /** A world whose plan has Delta once it is made. */
  function making(answer: (request: FakeRequest) => Response = () => json(DELTA, 201)) {
    let made = false;
    return world({
      more: {
        'POST /api/v1/plugins/products/planning/projects': (request) => {
          const response = answer(request);
          made = response.status === 201;
          return response;
        },
        'GET /api/v1/plugins/products/planning': () =>
          json({ ...PLAN_STATE, projects: made ? [...PLAN_STATE.projects, DELTA] : PLAN_STATE.projects }),
      },
    });
  }
  const DELTA: ProjectOut = {
    booking_type_id: 'bt-delta',
    name: 'Delta',
    color: ACME.color,
    archived: false,
    client_id: ACME.id,
    start: '2027-04-01',
    end: '2027-05-31',
    status: 'tentative',
    budget: { quota_id: 'q-delta', hours: 150 },
    default_amount: 4,
  };
  const posted = (api: ReturnType<typeof world>) =>
    api.requests.filter((request) => request.method === 'POST').map((request) => request.body);

  it('opens over the list in one short form, and closes back to it', async () => {
    const view = await open();
    const opener = screen.getByRole('link', { name: 'New project' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'New project' });
    expect(view.location()).toBe(`${PROJECTS}?project=new`);
    // The list stays where it was.
    expect(screen.getByRole('link', { name: 'Apollo', hidden: true })).toBeTruthy();
    expect([...select('Client').options].map((option) => option.text)).toEqual([
      'No client',
      'Acme',
      'Globex',
      'New client…',
    ]);
    expect([...select('Status').options].map((option) => option.text)).toEqual(['Tentative', 'Active', 'Done']);
    expect(select('Status').value).toBe('active');
    for (const label of ['Name', 'First day', 'Last day', 'Budget in hours', 'Color'])
      expect(input(label)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(view.location()).toBe(PROJECTS);
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('makes the project in one write, and the list shows it with the focus on it', async () => {
    const api = making();
    const view = await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: ' Delta ' } });
    fireEvent.change(select('Client'), { target: { value: ACME.id } });
    fireEvent.change(select('Status'), { target: { value: 'tentative' } });
    fireEvent.change(input('First day'), { target: { value: '2027-04-01' } });
    fireEvent.change(input('Last day'), { target: { value: '2027-05-31' } });
    fireEvent.change(input('Budget in hours'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(view.location()).toBe(PROJECTS));
    expect(posted(api)).toEqual([
      {
        name: 'Delta',
        client_id: ACME.id,
        status: 'tentative',
        start: '2027-04-01',
        end: '2027-05-31',
        budget_hours: 150,
      },
    ]);
    const added = await screen.findByRole('link', { name: 'Delta' });
    await waitFor(() => expect(document.activeElement).toBe(added));
    const said = screen.getByText(/^Project “Delta” added\./).closest('[role="status"]') as HTMLElement;
    const page = await within(said).findByRole('link', { name: 'Open the project' });
    expect(page.getAttribute('href')).toBe(`${PROJECTS}?project=bt-delta`);
  });

  it('with a mouse: client and status from their lists, the days typed part by part', async () => {
    mouse();
    const api = making();
    const view = await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Delta' } });
    await choose(screen.getByLabelText('Client'), 'Globex');
    await choose(screen.getByLabelText('Status'), 'Tentative');
    expect([chosen(screen.getByLabelText('Client')), chosen(screen.getByLabelText('Status'))]).toEqual([
      'Globex',
      'Tentative',
    ]);
    // The client's color, until another is chosen.
    expect(input('Color').value).toBe(GLOBEX.color);
    await setDay(screen.getByLabelText('First day'), '2027-04-01');
    await setDay(screen.getByLabelText('Last day'), '2027-05-31');
    fireEvent.change(input('Budget in hours'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(view.location()).toBe(PROJECTS));
    expect(posted(api)).toEqual([
      {
        name: 'Delta',
        client_id: GLOBEX.id,
        status: 'tentative',
        start: '2027-04-01',
        end: '2027-05-31',
        budget_hours: 150,
      },
    ]);
  });

  it('sends only what is filled in, and the color only once it is chosen', async () => {
    const api = making();
    await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Delta' } });
    fireEvent.change(select('Client'), { target: { value: ACME.id } });
    // The client's color, until another is chosen.
    expect(input('Color').value).toBe(ACME.color);
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(posted(api)).toHaveLength(1));
    expect(posted(api)[0]).toEqual({ name: 'Delta', client_id: ACME.id, status: 'active' });
  });

  it('sends a color chosen', async () => {
    const api = making();
    await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Delta' } });
    fireEvent.change(input('Color'), { target: { value: '#112233' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(posted(api)).toHaveLength(1));
    expect(posted(api)[0]).toEqual({ name: 'Delta', status: 'active', color: '#112233' });
  });

  it('refuses a project without a name, sending nothing', async () => {
    const api = making();
    await open('?project=new', api);
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(input('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it('refuses a last day before the first, sending nothing', async () => {
    const api = making();
    await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Delta' } });
    fireEvent.change(input('First day'), { target: { value: '2027-05-01' } });
    fireEvent.change(input('Last day'), { target: { value: '2027-04-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(input('Last day').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('The last day can’t be before the first.')).toBeTruthy();
    expect(writes(api)).toEqual([]);
  });

  it.each(['-1', '-0.5'])('refuses a budget of %j hours, sending nothing', async (value) => {
    const api = making();
    await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Delta' } });
    fireEvent.change(input('Budget in hours'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(input('Budget in hours').getAttribute('aria-invalid')).toBe('true'));
    expect(writes(api)).toEqual([]);
  });

  it('says at the name that another project has it', async () => {
    const api = making(() => refused(409, 'products.project_name_taken', { params: { name: 'Apollo' } }));
    const view = await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'apollo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    await waitFor(() => expect(input('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('A project named “Apollo” exists already. Choose another name.')).toBeTruthy();
    expect(view.location()).toBe(`${PROJECTS}?project=new`);
  });

  it('shows what the server refused as a sentence', async () => {
    const api = making(() => refused(403, 'forbidden'));
    await open('?project=new', api);
    fireEvent.change(input('Name'), { target: { value: 'Delta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));
    expect(await screen.findByText('You don’t have permission to do that.')).toBeTruthy();
  });

  describe('with a new client', () => {
    const CLIENTS = 'POST /api/v1/plugins/products/planning/clients';
    /** `project` answers the project, `client` the client; what each was sent, in order. */
    function withClient(
      answers: { project?: (request: FakeRequest) => Response; client?: () => Response; busy?: () => boolean } = {},
      language?: 'de',
    ) {
      const sent: [string, unknown][] = [];
      const api = world({
        language,
        more: {
          'GET /api/v1/plugins/products/planning': () =>
            answers.busy?.() ? refused(503, 'busy') : json({ ...PLAN_STATE, can: PLANNER_CAN }),
          [CLIENTS]: (request) => {
            sent.push(['client', request.body]);
            return answers.client?.() ?? json({ id: 'c-new', ...(request.body as object) }, 201);
          },
          'POST /api/v1/plugins/products/planning/projects': (request) => {
            sent.push(['project', request.body]);
            return answers.project?.(request) ?? json(DELTA, 201);
          },
        },
      });
      return { api, sent };
    }
    const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add the project' }));

    it('asks for its name in the same form, and makes it with the project', async () => {
      const { api, sent } = withClient();
      const view = await open('?project=new', api);
      fireEvent.change(input('Name'), { target: { value: 'Delta' } });
      expect(screen.queryByLabelText('Name of the new client')).toBeNull();
      await choose(select('Client'), 'New client…');
      // The project starts in the color the client gets: one no other client has.
      expect(input('Color').value).toBe('#22c55e');
      fireEvent.change(input('Name of the new client'), { target: { value: ' Initech ' } });
      expect(sent).toEqual([]);
      add();
      await waitFor(() => expect(view.location()).toBe(PROJECTS));
      expect(sent).toEqual([
        ['client', { name: 'Initech', color: '#22c55e' }],
        ['project', { name: 'Delta', client_id: 'c-new', status: 'active' }],
      ]);
    });

    it('makes it once, also when the project is refused and sent again', async () => {
      let tries = 0;
      const { api, sent } = withClient({
        project: () => {
          tries += 1;
          return tries === 1
            ? refused(409, 'products.project_name_taken', { params: { name: 'Apollo' } })
            : json(DELTA, 201);
        },
      });
      const view = await open('?project=new', api);
      fireEvent.change(input('Name'), { target: { value: 'Apollo' } });
      await choose(select('Client'), 'New client…');
      fireEvent.change(input('Name of the new client'), { target: { value: 'Initech' } });
      add();
      await waitFor(() => expect(input('Name').getAttribute('aria-invalid')).toBe('true'));
      // It is one of the clients by now, and the one chosen.
      expect(chosen(select('Client'))).toBe('Initech');
      expect(screen.queryByLabelText('Name of the new client')).toBeNull();
      expect(input('Color').value).toBe('#22c55e');
      fireEvent.change(input('Name'), { target: { value: 'Delta' } });
      add();
      await waitFor(() => expect(view.location()).toBe(PROJECTS));
      expect(sent.map(([what]) => what)).toEqual(['client', 'project', 'project']);
      expect(sent[2]?.[1]).toMatchObject({ name: 'Delta', client_id: 'c-new' });
    });

    it('stays with what was entered when the plan can’t be read again', async () => {
      let busy = false;
      const { api } = withClient({
        project: () => refused(409, 'products.project_name_taken', { params: { name: 'Apollo' } }),
        busy: () => busy,
      });
      const view = await open('?project=new', api);
      fireEvent.change(input('Name'), { target: { value: 'Apollo' } });
      await choose(select('Client'), 'New client…');
      fireEvent.change(input('Name of the new client'), { target: { value: 'Initech' } });
      busy = true;
      add();
      await waitFor(() => expect(input('Name').getAttribute('aria-invalid')).toBe('true'));
      await screen.findByRole('button', { name: 'Try again', hidden: true });
      expect(input('Name').value).toBe('Apollo');
      expect(chosen(select('Client'))).toBe('Initech');
      expect(view.location()).toBe(`${PROJECTS}?project=new`);
    });

    it('asks for the name, and makes nothing while the project’s own fields aren’t right', async () => {
      const { api, sent } = withClient();
      await open('?project=new', api);
      await choose(select('Client'), 'New client…');
      add();
      await waitFor(() => expect(input('Name of the new client').getAttribute('aria-invalid')).toBe('true'));
      expect(screen.getByText('Enter the client’s name.')).toBeTruthy();
      expect(input('Name').getAttribute('aria-invalid')).toBe('true');
      fireEvent.change(input('Name of the new client'), { target: { value: 'Initech' } });
      add();
      await waitFor(() => expect(input('Name of the new client').getAttribute('aria-invalid')).toBeNull());
      expect(sent).toEqual([]);
    });

    it('says at its name that another client has it, and makes no project', async () => {
      const { api, sent } = withClient({
        client: () => refused(409, 'products.client_name_taken', { params: { name: 'Acme' } }),
      });
      await open('?project=new', api);
      fireEvent.change(input('Name'), { target: { value: 'Delta' } });
      await choose(select('Client'), 'New client…');
      fireEvent.change(input('Name of the new client'), { target: { value: 'acme' } });
      add();
      await waitFor(() => expect(input('Name of the new client').getAttribute('aria-invalid')).toBe('true'));
      expect(input('Name').getAttribute('aria-invalid')).toBeNull();
      expect(sent.map(([what]) => what)).toEqual(['client']);
    });

    it('is in German', async () => {
      renderApp(`${PROJECTS}?project=new`, withClient({}, 'de').api);
      const field = await screen.findByLabelText('Kunde');
      await choose(field, 'Neuer Kunde …');
      expect(screen.getByLabelText('Name des neuen Kunden')).toBeTruthy();
      expectPlanningWords(document.body, 'de');
    });
  });

  it('tells a team member only planners add projects', async () => {
    await open('?project=new', world({ held: MEMBER }));
    expect(screen.getByText('Only planners can add projects.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add the project' })).toBeNull();
  });

  it.each(['en', 'de'] as const)('says none of the engine’s words (%s)', async (language) => {
    renderApp(`${PROJECTS}?project=new`, world({ language }));
    await screen.findByRole('dialog');
    expectPlanningWords(document.body, language);
  });
});
