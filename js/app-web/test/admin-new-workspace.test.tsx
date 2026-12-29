/**
 * A workspace from a template: an installed template or a template file, its
 * parameters, the sample bookings, "Check" (what would be made, and each warning) and "Create", in the UI's language,
 * and where each refusal shows.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi, sent, workspaceOut } from './admin';
import { choose, mouse, setDay } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp, sessionOut } from './render';

const VACATION = {
  id: 'vacation.team',
  name: 'Vacation planner',
  description: 'Leave requests and approvals',
  parameters: [{ key: 'team', label: 'Team name', type: 'text', required: true }],
};
const LAB = { id: 'equipment.lab', name: 'Lab equipment', description: null, parameters: [] };
const MADE = workspaceOut('w-new', 'Ops leave');

function applied(dryRun: boolean) {
  return json(
    {
      workspace: MADE,
      refs: {},
      warnings: dryRun
        ? [{ path: ['blocked_periods', 0, 'start'], code: 'template.time_skipped', params: {}, left_out: true }]
        : [],
      dry_run: dryRun,
    },
    dryRun ? 200 : 201,
  );
}

function api(routes: Record<string, Handler> = {}, session = sessionOut()) {
  return adminApi(
    {
      'GET /api/v1/templates': () => json([VACATION, LAB]),
      'POST /api/v1/templates/apply': (request) => applied((request.body as { dry_run?: boolean }).dry_run === true),
      'POST /api/v1/templates/describe': () =>
        json({ name: 'Room booking', description: 'Rooms by the hour', parameters: VACATION.parameters }),
      'GET /api/v1/workspaces/{workspace_id}': () => json(MADE),
      'GET /api/v1/plugins/ai/status': () => json({ setup: false, booking: false, mcp: false }),
      ...routes,
    },
    { session },
  );
}

async function installed(fake: ReturnType<typeof api>) {
  const app = renderApp('/o/a/admin/advanced/workspaces/new', fake);
  const choice = (await screen.findByLabelText('An installed template')) as HTMLInputElement;
  await waitFor(() => expect(choice.disabled).toBe(false));
  fireEvent.click(choice);
  return app;
}

function applies(fake: ReturnType<typeof api>) {
  return sent(fake.requests, 'POST', '/api/v1/templates/apply').map((request) => request.body);
}

function fileField(): HTMLInputElement {
  return screen.getByLabelText('Template file') as HTMLInputElement;
}

function pick(content: string) {
  const file = new File([content], 'rooms.json', { type: 'application/json' });
  fireEvent.change(fileField(), { target: { files: [file] } });
}

const DEFAULTED = {
  id: 'products.equipment',
  name: 'Equipment booking',
  description: null,
  parameters: [
    { key: 'time_zone', label: 'Time zone', type: 'text', required: true },
    { key: 'opening', label: 'Opens at', type: 'text', required: true },
    { key: 'closing', label: 'Closes at', type: 'text', required: false },
  ],
  defaults: { time_zone: 'Europe/Berlin', opening: '08:00', closing: '18:00' },
};

describe('a template’s defaults', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prefill its parameters, the browser’s zone over the template’s; a cleared one is sent as null', async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat('en').resolvedOptions(),
      timeZone: 'America/New_York',
    });
    const fake = api({
      'GET /api/v1/templates': () => json([DEFAULTED]),
      'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }]),
    });
    await installed(fake);
    expect(((await screen.findByLabelText('Opens at')) as HTMLInputElement).value).toBe('08:00');
    expect((screen.getByLabelText('Time zone') as HTMLInputElement).value).toBe('America/New_York');
    fireEvent.change(screen.getByLabelText('Closes at'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Opens at'), { target: { value: '07:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(applies(fake)).toHaveLength(1));
    expect((applies(fake)[0] as { parameters: unknown }).parameters).toEqual({
      time_zone: 'America/New_York',
      opening: '07:30',
      closing: null,
    });
  });

  it.each([
    ['the countries', '/api/v1/holidays/countries'],
    ['the plugins', '/api/v1/plugins'],
  ])('are sent, not null, when "Create workspace" is pressed before %s are read', async (_, path) => {
    const fake = api({
      'GET /api/v1/templates': () => json([DEFAULTED]),
      'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }]),
      [`GET ${path}`]: () => new Promise<Response>(() => undefined), // still being read
    });
    await installed(fake);
    await waitFor(() => expect(sent(fake.requests, 'GET', path)).toHaveLength(1));
    expect(screen.queryByLabelText('Opens at')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(applies(fake)).toHaveLength(1));
    expect((applies(fake)[0] as { parameters: unknown }).parameters).toEqual({
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      opening: '08:00',
      closing: '18:00',
    });
  });
});

describe('a workspace from an installed template', () => {
  it('lists the installed templates in the UI’s language, with their descriptions', async () => {
    const fake = api();
    await installed(fake);
    const select = screen.getByLabelText('Template') as HTMLSelectElement;
    expect([...select.options].map((option) => option.text)).toEqual(['Vacation planner', 'Lab equipment']);
    expect(screen.getByText('Leave requests and approvals')).toBeTruthy();
    expect(sent(fake.requests, 'GET', '/api/v1/templates')[0]?.query.get('locale')).toBe('en');
    fireEvent.change(select, { target: { value: 'equipment.lab' } });
    expect(screen.queryByText('Leave requests and approvals')).toBeNull();
    expect(screen.queryByLabelText('Team name')).toBeNull();
  });

  it('leaves out a product’s own templates: the product adds its workspace itself', async () => {
    const own = (id: string) => ({ ...LAB, id, name: 'Leave', product: 'products.leave' });
    const all = [VACATION, own('products.leave_product'), own('products.leave_samples'), { ...LAB, product: null }];
    await installed(api({ 'GET /api/v1/templates': () => json(all) }));
    const select = screen.getByLabelText('Template') as HTMLSelectElement;
    expect([...select.options].map((option) => option.text)).toEqual(['Vacation planner', 'Lab equipment']);
  });

  it('shows a refusal only for the template it was about', async () => {
    const fake = api({
      'POST /api/v1/templates/apply': () =>
        refused(422, 'validation_failed', {
          errors: [{ path: ['body', 'template', 'resources', 0, 'name'], code: 'field.required', params: {} }],
        }),
    });
    await installed(fake);
    const samples = screen.getByLabelText('Add the template’s sample bookings') as HTMLInputElement;
    fireEvent.click(samples);
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByRole('alert');
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'equipment.lab' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(samples.checked).toBe(false); // what else was entered stays
  });

  it('says none are installed and offers no such choice', async () => {
    renderApp('/o/a/admin/advanced/workspaces/new', api({ 'GET /api/v1/templates': () => json([]) }));
    expect(await screen.findByText('No templates are installed.')).toBeTruthy();
    expect((screen.getByLabelText('An installed template') as HTMLInputElement).disabled).toBe(true);
  });

  it('checks what it would make, with each warning, and changes nothing', async () => {
    const fake = api();
    await installed(fake);
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    expect((screen.getByLabelText('Add the template’s sample bookings') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('This creates the workspace Ops leave.')).toBeTruthy();
    expect(applies(fake)).toEqual([
      { template: 'vacation.team', parameters: { team: 'Ops' }, samples: true, locale: 'en', dry_run: true },
    ]);
    const warning = screen.getByText(/the clocks skip it/).closest('li') as HTMLElement;
    expect(within(warning).getByText('blocked_periods.0.start')).toBeTruthy();
    expect(within(warning).getByText('Left out')).toBeTruthy();
  });

  it('creates it after a Check clicked twice: a click dropped while busy leaves no dry run behind', async () => {
    const fake = api();
    const app = await installed(fake);
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    const check = screen.getByRole('button', { name: 'Check' });
    fireEvent.click(check);
    fireEvent.click(check);
    expect(await screen.findByText('This creates the workspace Ops leave.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new'));
    expect(applies(fake).map((body) => (body as { dry_run: boolean }).dry_run)).toEqual([true, false]);
  });

  it('says at its settings that it was made, by name, where who hears the page starts', async () => {
    let items: (typeof MADE)[] = [];
    const app = await installed(
      api({
        'GET /api/v1/workspaces': () => json({ items, next_cursor: null, actions: { 'w-new': ['view', 'admin'] } }),
      }),
    );
    items = [MADE];
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    const said = await screen.findByText('Workspace Ops leave created.');
    expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new');
    await waitFor(() => expect(document.activeElement).toBe(said.closest('[role="status"]')));
    const nav = within(screen.getByRole('navigation', { name: 'Navigation' }));
    expect(await nav.findByRole('link', { name: 'Ops leave' }), 'the navigation lists it').toBeTruthy();
    // Said once: not when the reader comes back, when it may have another name.
    app.go('/o/a/admin/advanced/workspaces/w-new/tree');
    await screen.findByRole('heading', { level: 1, name: 'Tree' });
    app.go(-1);
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(screen.queryByText('Workspace Ops leave created.')).toBeNull();
  });

  it('says so of an empty one too', async () => {
    renderApp('/o/a/admin/advanced/workspaces/new', api({ 'POST /api/v1/workspaces': () => json(MADE, 201) }));
    fireEvent.click(await screen.findByLabelText('Empty'));
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ops leave' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText('Workspace Ops leave created.')).toBeTruthy();
  });

  it('creates it, without the samples when asked, and opens it', async () => {
    const fake = api();
    const app = await installed(fake);
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    fireEvent.click(screen.getByLabelText('Add the template’s sample bookings'));
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new'));
    expect(applies(fake)).toEqual([
      { template: 'vacation.team', parameters: { team: 'Ops' }, samples: false, locale: 'en', dry_run: false },
    ]);
  });

  it('asks in German under German', async () => {
    const fake = api({}, sessionOut({ user: { ...sessionOut().user, locale: 'de-DE' } }));
    renderApp('/o/a/admin/advanced/workspaces/new', fake);
    const choice = (await screen.findByLabelText('Einer installierten Vorlage')) as HTMLInputElement;
    await waitFor(() => expect(choice.disabled).toBe(false));
    fireEvent.click(choice);
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await screen.findByText('Damit entsteht der Arbeitsbereich Ops leave.');
    // The whole tag: a template's week anchor starts the week where the timeline does.
    expect(sent(fake.requests, 'GET', '/api/v1/templates')[0]?.query.get('locale')).toBe('de-DE');
    expect((applies(fake)[0] as { locale: string }).locale).toBe('de-DE');
  });

  it('shows a parameter’s refusal at it, and the template’s in the summary with its place', async () => {
    const fake = api({
      'POST /api/v1/templates/apply': () =>
        refused(422, 'validation_failed', {
          errors: [
            { path: ['body', 'parameters', 'team'], code: 'field.required', params: {} },
            { path: ['body', 'template', 'booking_types', 0, 'name'], code: 'field.required', params: {} },
          ],
        }),
    });
    await installed(fake);
    await screen.findByLabelText('Team name');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    const summary = await screen.findByRole('alert');
    expect(summary.textContent).toBe('“name” is required. (booking_types.0.name)');
    const team = screen.getByLabelText('Team name');
    expect(team.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(team.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '')?.textContent).toBe(
      '“team” is required.',
    );
  });

  it('says so at the template when it’s gone', async () => {
    const fake = api({
      'POST /api/v1/templates/apply': () =>
        refused(422, 'validation_failed', {
          errors: [{ path: ['body', 'template'], code: 'reference.not_found', params: {} }],
        }),
    });
    await installed(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(screen.getByLabelText('Template').getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('“template” refers to something that doesn’t exist.')).toBeTruthy();
  });

  it('forgets the last check when the choice changes', async () => {
    await installed(api());
    await screen.findByLabelText('Team name');
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByText('This creates the workspace Ops leave.');
    fireEvent.click(screen.getByLabelText('A template file'));
    fireEvent.click(screen.getByLabelText('An installed template'));
    expect(screen.queryByText('This creates the workspace Ops leave.')).toBeNull();
  });
});

describe('with a mouse', () => {
  it('takes the template from its list and a parameter’s day key by key', async () => {
    mouse();
    const DATED = {
      ...LAB,
      parameters: [{ key: 'opens_on', label: 'Opens on', type: 'date', required: true }],
    };
    const fake = api({ 'GET /api/v1/templates': () => json([VACATION, DATED]) });
    const app = await installed(fake);
    await choose(await screen.findByLabelText('Template'), 'Lab equipment');
    await setDay(await screen.findByRole('group', { name: 'Opens on' }), '2027-01-11');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new'));
    expect(applies(fake)).toEqual([
      {
        template: 'equipment.lab',
        parameters: { opens_on: '2027-01-11' },
        samples: true,
        locale: 'en',
        dry_run: false,
      },
    ]);
  });
});

describe('a workspace from a template file', () => {
  const DOCUMENT = { format: 'open-scheduler.template/1', workspace: { name: 'Rooms' } };

  async function fromFile(fake: ReturnType<typeof api>) {
    const app = renderApp('/o/a/admin/advanced/workspaces/new', fake);
    fireEvent.click(await screen.findByLabelText('A template file'));
    return app;
  }

  it('describes the file in the UI’s language, shows its parameters, and sends the document', async () => {
    const fake = api();
    const app = await fromFile(fake);
    pick(JSON.stringify(DOCUMENT));
    expect(await screen.findByText('Rooms by the hour')).toBeTruthy();
    // A long name without a space wraps rather than widening the page.
    expect(getComputedStyle(screen.getByText('Room booking')).overflowWrap).toBe('anywhere');
    expect(sent(fake.requests, 'POST', '/api/v1/templates/describe')[0]?.body).toEqual({
      template: DOCUMENT,
      locale: 'en',
    });
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new'));
    expect(applies(fake)).toEqual([
      { template: DOCUMENT, parameters: { team: 'Ops' }, samples: true, locale: 'en', dry_run: false },
    ]);
  });

  it('shows what’s wrong with the file at the file field, with its place', async () => {
    const fake = api({
      'POST /api/v1/templates/describe': () =>
        refused(422, 'validation_failed', {
          errors: [{ path: ['body', 'template', 'workspace', 'name'], code: 'field.required', params: {} }],
        }),
    });
    await fromFile(fake);
    pick(JSON.stringify(DOCUMENT));
    await waitFor(() => expect(fileField().getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('“name” is required. (workspace.name)')).toBeTruthy();
  });

  it('gives each thing wrong with the file a line of its own', async () => {
    const wrong = (...path: string[]) => ({ path: ['body', 'template', ...path], code: 'field.required', params: {} });
    const fake = api({
      'POST /api/v1/templates/describe': () =>
        refused(422, 'validation_failed', { errors: [wrong('version'), wrong('workspace', 'name')] }),
    });
    await fromFile(fake);
    pick(JSON.stringify(DOCUMENT));
    const said = await screen.findByText(/“version” is required/);
    expect(said.textContent).toBe('“version” is required. (version)\n“name” is required. (workspace.name)');
    expect(getComputedStyle(said).whiteSpace).toBe('pre-line');
  });

  it('refuses a file that isn’t JSON, or isn’t an object, before asking the server', async () => {
    const fake = api();
    await fromFile(fake);
    pick('{ not json');
    expect(await screen.findByText('This file isn’t JSON.')).toBeTruthy();
    expect(screen.getByText('rooms.json')).toBeTruthy(); // the file it says that of
    expect(fileField().getAttribute('aria-invalid')).toBe('true');
    pick('[1, 2]');
    expect(await screen.findByText('This file isn’t a template: a template is a JSON object.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/templates/describe')).toHaveLength(0);
  });

  it('asks for a file before anything else', async () => {
    const fake = api();
    await fromFile(fake);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(fileField().getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Choose a template file.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(fileField()));
    expect(applies(fake)).toHaveLength(0);
  });
});

describe('the preview of what a template makes (M9 spec §3.5)', () => {
  function preview(name: string) {
    return {
      workspace: { name, time_zone: 'Europe/Berlin', views: {} },
      resource_types: [{ name: 'Person', fields: [], resources: 2 }],
      tree: [],
      booking_types: [],
      quotas: [],
      blocked_periods: [],
      assignments: [],
      samples: 0,
    };
  }

  function described(request: FakeRequest) {
    const body = request.body as { parameters?: { team?: string } };
    const team = body.parameters?.team ?? 'Team';
    return json({ ...VACATION, defaults: {}, preview: preview(`${team} leave`) });
  }

  it('shows an installed template’s, and follows "Check" with the parameters given', async () => {
    const fake = api({ 'POST /api/v1/templates/describe': described });
    await installed(fake);
    const region = await screen.findByRole('region', { name: 'What it makes' });
    expect(within(region).getByText('The workspace Team leave, in Europe/Berlin')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/templates/describe')[0]?.body).toEqual({
      template: 'vacation.team',
      locale: 'en',
      parameters: {},
    });
    fireEvent.change(await screen.findByLabelText('Team name'), { target: { value: 'Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('The workspace Ops leave, in Europe/Berlin')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/templates/describe').at(-1)?.body).toEqual({
      template: 'vacation.team',
      locale: 'en',
      parameters: { team: 'Ops' },
    });
  });

  it('is made with the values the form starts with, the browser’s zone over the template’s', async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat('en').resolvedOptions(),
      timeZone: 'America/New_York',
    });
    const fake = api({
      'GET /api/v1/templates': () => json([DEFAULTED]),
      'POST /api/v1/templates/describe': described,
    });
    await installed(fake);
    await screen.findByRole('region', { name: 'What it makes' });
    await waitFor(() =>
      expect(sent(fake.requests, 'POST', '/api/v1/templates/describe').at(-1)?.body).toEqual({
        template: DEFAULTED.id,
        locale: 'en',
        parameters: { time_zone: 'America/New_York', opening: '08:00', closing: '18:00' },
      }),
    );
  });

  it('shows a file’s once it’s described', async () => {
    const fake = api({ 'POST /api/v1/templates/describe': described });
    renderApp('/o/a/admin/advanced/workspaces/new', fake);
    fireEvent.click(await screen.findByLabelText('A template file'));
    pick(JSON.stringify({ format: 'open-scheduler.template/1', workspace: { name: 'Rooms' } }));
    const region = await screen.findByRole('region', { name: 'What it makes' });
    expect(within(region).getByText('Person: 2 resources')).toBeTruthy();
  });
});
