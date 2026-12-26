/**
 * Resource planning's Settings (M10 spec §7.2): the plan's clients, added, renamed, recolored and deleted (one question
 * that names its projects), a name another client has refused in a sentence; and the default allocation, which new
 * projects take.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeRequest } from './fake-api';
import { json, refused } from './fake-api';
import { ACME, expectPlanningWords, GLOBEX, PLAN_STATE, PLANNER, planningWorld } from './planning';
import { renderApp } from './render';

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => () => <div data-testid={name} />;
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({ Calendar: () => <div data-testid="calendar" /> }));

const INITECH = { id: 'c-initech', name: 'Initech', color: '#22c55e' };

function world(
  options: {
    language?: 'en' | 'de';
    can?: Partial<typeof PLAN_STATE.can>;
    plan?: Partial<typeof PLAN_STATE>;
    post?: (request: FakeRequest) => Response;
    patch?: (request: FakeRequest) => Response;
  } = {},
) {
  return planningWorld({
    held: PLANNER,
    ...(options.language ? { language: options.language } : {}),
    ...(options.can ? { can: options.can } : {}),
    ...(options.plan ? { plan: options.plan } : {}),
    more: {
      'POST /api/v1/plugins/products/planning/clients': options.post ?? (() => json(INITECH, 201)),
      'PATCH /api/v1/plugins/products/planning/clients/{client_id}':
        options.patch ?? ((request) => json({ ...ACME, ...(request.body as object) })),
      'DELETE /api/v1/plugins/products/planning/clients/{client_id}': () => new Response(null, { status: 204 }),
      'PUT /api/v1/plugins/products/planning/settings': (request) =>
        json({ ...PLAN_STATE, ...(request.body as object) }),
    },
  });
}

const sent = (api: ReturnType<typeof world>, method: string, tail: RegExp) =>
  api.requests.filter((request) => request.method === method && tail.test(request.path));
const planReads = (api: ReturnType<typeof world>) =>
  api.requests.filter((request) => request.method === 'GET' && request.path.endsWith('/products/planning')).length;

const clients = () => screen.findByRole('region', { name: 'Clients' });
const itemOf = async (name: string) => {
  const list = within(await clients()).getByRole('list');
  const item = within(list)
    .getAllByRole('listitem')
    .find((entry) => entry.querySelector('.planning-client-name')?.textContent === name);
  if (!item) throw new Error(`no client ${name}`);
  return within(item);
};

const adding = async () => {
  fireEvent.click(within(await clients()).getByRole('button', { name: 'Add client' }));
  return within(await screen.findByRole('dialog', { name: 'Add client' }));
};
const editing = async (name: string) => {
  fireEvent.click((await itemOf(name)).getByRole('button', { name: `Edit ${name}` }));
  return within(await screen.findByRole('dialog', { name: `Edit ${name}` }));
};

beforeEach(() => window.localStorage.clear());

describe('the clients', () => {
  it('lists each with its projects', async () => {
    renderApp('/o/a/planning/settings', world());
    const acme = await itemOf('Acme');
    expect(acme.getByText('Projects: Apollo')).toBeTruthy();
    expect((await itemOf('Globex')).getByText('Projects: Borealis')).toBeTruthy();
  });

  it('adds one in a color no other client has', async () => {
    const api = world();
    renderApp('/o/a/planning/settings', api);
    const section = within(await clients());
    const before = planReads(api);
    const form = await adding();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: '  Initech ' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await section.findByText('Added Initech.')).toBeTruthy();
    expect(sent(api, 'POST', /\/clients$/).map((request) => request.body)).toEqual([
      { name: 'Initech', color: '#22c55e' },
    ]);
    await waitFor(() => expect(planReads(api)).toBeGreaterThan(before));
  });

  it('wants a name, and sends nothing without one', async () => {
    const api = world();
    renderApp('/o/a/planning/settings', api);
    const form = await adding();
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(form.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'));
    expect(form.getByText('Enter the client’s name.')).toBeTruthy();
    expect(sent(api, 'POST', /\/clients$/)).toEqual([]);
  });

  it('says a name another client has as a sentence at the name', async () => {
    renderApp(
      '/o/a/planning/settings',
      world({ post: () => refused(409, 'products.client_name_taken', { params: { name: 'acme' } }) }),
    );
    const form = await adding();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'acme' } });
    fireEvent.click(form.getByRole('button', { name: 'Add' }));
    expect(await form.findByText('A client named “acme” exists already. Choose another name.')).toBeTruthy();
    expect(form.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
  });

  it('renames one, sending only what changed', async () => {
    const api = world();
    renderApp('/o/a/planning/settings', api);
    const form = await editing('Acme');
    expect(form.getByText(/existing projects keep theirs/)).toBeTruthy();
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Acme Corp' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved Acme Corp.')).toBeTruthy();
    expect(sent(api, 'PATCH', /\/clients\/c-acme$/).map((request) => request.body)).toEqual([{ name: 'Acme Corp' }]);
    // The plan is read again, and the focus is on the client.
    await waitFor(() => expect(document.activeElement?.closest('[data-row]')?.getAttribute('data-row')).toBe('c-acme'));
  });

  it('recolors one', async () => {
    const api = world();
    renderApp('/o/a/planning/settings', api);
    const form = await editing('Globex');
    fireEvent.change(form.getByLabelText('Color'), { target: { value: '#123456' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved Globex.');
    expect(sent(api, 'PATCH', /\/clients\/c-globex$/).map((request) => request.body)).toEqual([{ color: '#123456' }]);
  });

  it('says a new name another client has as a sentence', async () => {
    renderApp(
      '/o/a/planning/settings',
      world({ patch: () => refused(409, 'products.client_name_taken', { params: { name: 'Globex' } }) }),
    );
    const form = await editing('Acme');
    fireEvent.change(form.getByLabelText('Name'), { target: { value: 'Globex' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText('A client named “Globex” exists already. Choose another name.')).toBeTruthy();
  });

  it('deletes one after a question that names its projects', async () => {
    const api = world({
      plan: {
        projects: PLAN_STATE.projects.map((project) =>
          project.client_id === null ? { ...project, client_id: ACME.id } : project,
        ),
      },
    });
    renderApp('/o/a/planning/settings', api);
    const acme = await itemOf('Acme');
    fireEvent.click(acme.getByRole('button', { name: 'Delete' }));
    expect(acme.getByText('Its projects Apollo and Cosmos go on without a client.')).toBeTruthy();
    fireEvent.click(acme.getByRole('button', { name: 'Delete Acme' }));
    expect(await screen.findByText('Deleted Acme.')).toBeTruthy();
    expect(sent(api, 'DELETE', /\/clients\/c-acme$/)).toHaveLength(1);
  });

  it('asks about a client without projects too', async () => {
    renderApp('/o/a/planning/settings', world({ plan: { clients: [ACME, GLOBEX, INITECH] } }));
    const initech = await itemOf('Initech');
    expect(initech.getByText('No projects')).toBeTruthy();
    fireEvent.click(initech.getByRole('button', { name: 'Delete' }));
    expect(initech.getByText('No project has this client.')).toBeTruthy();
  });

  it('shows someone the plan doesn’t take for a planner the clients, and no way to change them', async () => {
    renderApp('/o/a/planning/settings', world({ can: { plan: false, roles: false, reports: false } }));
    const section = within(await clients());
    expect(section.getByText('Acme')).toBeTruthy();
    expect(section.queryAllByRole('button')).toEqual([]);
    expect(screen.getByText('Only the plan’s planners can change its settings.')).toBeTruthy();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getByText('New projects’ allocations take 4 h a day.')).toBeTruthy();
  });
});

describe('the default allocation', () => {
  const section = () => screen.findByRole('region', { name: 'Default allocation' });

  it('shows it, says it applies to new projects only, and saves it', async () => {
    const api = world();
    renderApp('/o/a/planning/settings', api);
    const allocation = within(await section());
    const field = allocation.getByLabelText('Hours a day') as HTMLInputElement;
    expect(field.value).toBe('4');
    expect(allocation.getByText(/applies to projects made from now on/)).toBeTruthy();
    fireEvent.change(field, { target: { value: '6.5' } });
    fireEvent.click(allocation.getByRole('button', { name: 'Save' }));
    expect(await allocation.findByText('Saved.')).toBeTruthy();
    expect(sent(api, 'PUT', /\/planning\/settings$/).map((request) => request.body)).toEqual([
      { default_allocation: 6.5 },
    ]);
  });

  it('says how long a working day is and where it is set, and offers no field for it', async () => {
    renderApp('/o/a/planning/settings', world({ plan: { hours_per_day: 7.5 } }));
    const allocation = within(await section());
    expect(
      allocation.getByText(
        'A working day here has 7.5 hours, as in the first location’s working week (see Locations).',
      ),
    ).toBeTruthy();
    expect(allocation.getAllByRole('spinbutton')).toHaveLength(1);
  });

  it('says how long a working day is to someone who isn’t a planner too', async () => {
    renderApp('/o/a/planning/settings', world({ can: { plan: false, roles: false, reports: false } }));
    const allocation = within(await section());
    expect(
      allocation.getByText('A working day here has 8 hours, as in the first location’s working week (see Locations).'),
    ).toBeTruthy();
  });

  it.each(['0', '25', ''])('refuses %j in a sentence, sending nothing', async (value) => {
    const api = world();
    renderApp('/o/a/planning/settings', api);
    const allocation = within(await section());
    fireEvent.change(allocation.getByLabelText('Hours a day'), { target: { value } });
    fireEvent.click(allocation.getByRole('button', { name: 'Save' }));
    expect(await allocation.findByText('Enter more than 0 and at most 24 hours a day.')).toBeTruthy();
    expect(sent(api, 'PUT', /\/planning\/settings$/)).toEqual([]);
  });

  it('says the server’s refusal', async () => {
    const api = world();
    api.route('PUT /api/v1/plugins/products/planning/settings', () => refused(403, 'forbidden'));
    renderApp('/o/a/planning/settings', api);
    const allocation = within(await section());
    fireEvent.click(allocation.getByRole('button', { name: 'Save' }));
    expect(await allocation.findByRole('alert')).toBeTruthy();
  });
});

describe('words', () => {
  it.each(['en', 'de'] as const)('never says the engine’s words (%s)', async (language) => {
    renderApp('/o/a/planning/settings', world({ language }));
    await screen.findAllByRole('region');
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    const acme = screen
      .getAllByRole('button')
      .find((button) => button.textContent === 'Löschen' || button.textContent === 'Delete');
    if (acme) fireEvent.click(acme);
    expectPlanningWords(document.body, language);
  });

  it('speaks German', async () => {
    renderApp('/o/a/planning/settings', world({ language: 'de' }));
    expect(await screen.findByRole('region', { name: 'Kunden' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Standard-Zuteilung' })).toBeTruthy();
    expect(screen.getByText(/gilt für Projekte, die ab jetzt angelegt werden/)).toBeTruthy();
    // The Schedule is the "Einsatzplan" in German, as the server names the page.
    expect(screen.getByText(/in den Filtern des Einsatzplans/)).toBeTruthy();
    expect(
      screen.getByText(
        'Ein Arbeitstag hat hier 8 Stunden, wie in der Arbeitswoche des ersten Standorts (siehe „Standorte“).',
      ),
    ).toBeTruthy();
  });

  it('calls planners “Planer” in German', async () => {
    renderApp('/o/a/planning/settings', world({ language: 'de', can: { plan: false, roles: false, reports: false } }));
    expect(await screen.findByText('Die Einstellungen der Planung können nur ihre Planer ändern.')).toBeTruthy();
  });
});
