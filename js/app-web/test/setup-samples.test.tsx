/**
 * The setup's last step, the sample workspaces (M8 spec §8.4; part G plan, decision 15): the installed templates,
 * ticked unless one needs a value without a default; one apply each, in the setup's language, with the browser's
 * zone and country where a template takes them; one refused leaves the others; "Skip"; none installed; and `/setup`
 * once set up.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORGANIZATION_HEADER } from '../src/api/connection';
import { browserZone } from '../src/pages/place-defaults';
import { type Handler, json, problem } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const ZONE_AND_COUNTRY = [
  { key: 'time_zone', label: 'Time zone', type: 'text', required: true },
  { key: 'country', label: 'Country', type: 'text', required: false },
];
const VACATION = {
  id: 'templates.vacation',
  name: 'Vacation and absence',
  description: 'Leave requests',
  parameters: ZONE_AND_COUNTRY,
  defaults: { time_zone: 'Europe/Berlin', country: 'DE' },
};
const EQUIPMENT = {
  id: 'templates.equipment',
  name: 'Equipment booking',
  description: null,
  parameters: [ZONE_AND_COUNTRY[0]],
  defaults: { time_zone: 'Europe/Berlin' },
};
const ROOMS = {
  id: 'rooms.meeting',
  name: 'Meeting rooms',
  description: null,
  parameters: [{ key: 'seats', label: 'Seats', type: 'number', required: true }],
  defaults: {},
};

function settingUp(routes: Record<string, Handler> = {}, locale = 'en-GB') {
  const state = { done: false };
  const session = sessionOut({
    organizations: [{ id: 'o-acme', name: 'Acme' }],
    current_organization: 'o-acme',
    user: { ...sessionOut().user, locale },
  });
  const api = apiFor(null, undefined, {
    'GET /api/app/v1/status': () => json(statusOut({ setup_required: !state.done })),
    'GET /api/app/v1/session': () => (state.done ? json(session) : json(problemBody(), 401)),
    'POST /api/app/v1/setup': () => {
      state.done = true;
      return json({ status: 'signed_in', csrf_token: 'token-1' });
    },
    'GET /api/v1/templates': () => json([VACATION, EQUIPMENT, ROOMS]),
    'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'GB' }, { code: 'US' }]),
    'POST /api/v1/templates/apply': () => json({ workspace: {}, refs: {}, warnings: [], dry_run: false }, 201),
    ...routes,
  });
  return api;
}

function problemBody() {
  return { type: 'about:blank', title: 'Unauthorized', status: 401, code: 'auth.required', params: {} };
}

async function setUp(api: ReturnType<typeof settingUp>) {
  const app = renderApp('/setup', api);
  await screen.findByRole('heading', { level: 1, name: 'Set up Open Scheduler' });
  const values: Record<string, string> = {
    'Setup code': 'DEV0-DEV0-DEV0-DEV0',
    'Your name': 'Alice',
    'Email address': 'alice@x.example',
    Password: 'correct horse battery',
    'Name of your organization': 'Acme',
  };
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
  await screen.findByRole('heading', { level: 1, name: 'Start with the sample workspaces' });
  await screen.findByRole('button', { name: /^(Skip|Continue)$/ });
  return app;
}

function applies(api: ReturnType<typeof settingUp>) {
  return api.requests.filter((request) => request.path === '/api/v1/templates/apply');
}

afterEach(() => vi.restoreAllMocks());

describe('the sample workspaces step', () => {
  it('lists the templates, ticked unless one needs a value without a default', async () => {
    await setUp(settingUp());
    const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
    expect([box('Vacation and absence'), box('Equipment booking'), box('Meeting rooms')].map((b) => b.checked)).toEqual(
      [true, true, false],
    );
    expect(box('Include sample bookings').checked).toBe(true);
  });

  it('applies each ticked one in the setup’s language, with the browser’s zone and the country it knows', async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat('en').resolvedOptions(),
      timeZone: 'Europe/London',
    });
    const api = settingUp();
    const app = await setUp(api);
    fireEvent.click(screen.getByLabelText('Include sample bookings'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await screen.findByText('Equipment booking: done');
    expect(screen.getByText('Vacation and absence: done')).toBeTruthy();
    expect(applies(api).map((request) => request.body)).toEqual([
      {
        template: 'templates.vacation',
        locale: 'en-GB',
        samples: false,
        parameters: { time_zone: 'Europe/London', country: 'GB' },
      },
      { template: 'templates.equipment', locale: 'en-GB', samples: false, parameters: { time_zone: 'Europe/London' } },
    ]);
    expect(applies(api).map((request) => request.headers.get(ORGANIZATION_HEADER))).toEqual(['o-acme', 'o-acme']);
    expect(api.requests.find((r) => r.path === '/api/v1/templates')?.query.get('locale')).toBe('en-GB');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-acme'));
  });

  it('leaves a zone the server doesn’t know to the template’s default (review: Etc/Unknown, old tzdata)', async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat('en').resolvedOptions(),
      timeZone: 'America/Ciudad_Juarez',
    });
    const api = settingUp({
      'POST /api/v1/templates/apply': (request) => {
        const parameters = (request.body as { parameters: Record<string, unknown> }).parameters;
        if (parameters.time_zone === 'America/Ciudad_Juarez') {
          const unknown = { code: 'time.unknown_zone', path: ['body', 'time_zone'], params: {} };
          return json(problem(422, 'validation_failed', { errors: [unknown] }), 422);
        }
        return json({ workspace: {}, refs: {}, warnings: [], dry_run: false }, 201);
      },
    });
    await setUp(api);
    fireEvent.click(screen.getByLabelText('Equipment booking'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await screen.findByText('Vacation and absence: done');
    expect(applies(api).map((request) => (request.body as { parameters: unknown }).parameters)).toEqual([
      { time_zone: 'America/Ciudad_Juarez', country: 'GB' },
      { country: 'GB' },
    ]);
  });

  it('sends no zone when the browser knows none (Etc/Unknown)', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat('en').resolvedOptions(),
      timeZone: 'Etc/Unknown',
    });
    expect(browserZone()).toBeNull();
  });

  it('waits for the holiday library’s countries before it starts, so the country is never dropped (review)', async () => {
    let answer: (response: Response) => void = () => undefined;
    const countries = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const api = settingUp({ 'GET /api/v1/holidays/countries': () => countries });
    await setUp(api);
    const start = screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    answer(json([{ code: 'GB' }]));
    await waitFor(() => expect(start.disabled).toBe(false));
    fireEvent.click(screen.getByLabelText('Equipment booking'));
    fireEvent.click(start);
    await waitFor(() => expect(applies(api)).toHaveLength(1));
    const body = applies(api)[0]?.body as { parameters: Record<string, unknown> } | undefined;
    expect(body?.parameters).toHaveProperty('country', 'GB');
  });

  it('leaves out a country the holiday library doesn’t know', async () => {
    const api = settingUp({}, 'fr-CA');
    await setUp(api);
    fireEvent.click(screen.getByLabelText('Equipment booking'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(applies(api)).toHaveLength(1));
    const body = applies(api)[0]?.body as { parameters: Record<string, unknown> } | undefined;
    expect(body?.parameters).not.toHaveProperty('country');
  });

  it('says which one was refused, and still applies the others; a second click applies nothing twice', async () => {
    let calls = 0;
    const api = settingUp({
      'POST /api/v1/templates/apply': () => {
        calls += 1;
        return calls === 1
          ? json(problem(422, 'validation_failed', { errors: [{ code: 'value.invalid', path: [], params: {} }] }), 422)
          : json({ workspace: {}, refs: {}, warnings: [], dry_run: false }, 201);
      },
    });
    await setUp(api);
    const start = screen.getByRole('button', { name: 'Start' });
    fireEvent.click(start);
    fireEvent.click(start);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/^Vacation and absence: /);
    await screen.findByText('Equipment booking: done');
    expect(applies(api)).toHaveLength(2);
  });

  it('skips to the empty organization', async () => {
    const api = settingUp();
    const app = await setUp(api);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-acme'));
    expect(applies(api)).toHaveLength(0);
  });

  it('says when none are installed, and continues', async () => {
    const api = settingUp({ 'GET /api/v1/templates': () => json([]) });
    const app = await setUp(api);
    expect(screen.getByText('No templates are installed, so your organization starts empty.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-acme'));
  });
});

describe('/setup once set up', () => {
  it('sends a signed-in person to their organization', async () => {
    const app = renderApp(
      '/setup',
      apiFor(sessionOut({ organizations: [{ id: 'o-acme', name: 'Acme' }], current_organization: 'o-acme' })),
    );
    await waitFor(() => expect(app.location()).toBe('/o/o-acme'));
  });
});
