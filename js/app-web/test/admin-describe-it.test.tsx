/**
 * "Describe it" on "New workspace" (M9 spec §3.1): offered when the AI
 * plugin's status says setup is on; the description, the workspace's language and the samples box are posted, the
 * setup is polled every 2 s with its progress shown, and a done setup goes through the file flow (preview,
 * parameters, "Check", "Create"), the summary marked as the AI's. Cancel, a reload, an expired setup, a failed one and
 * a throttled one each say what happened.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETUP_POLL } from '../src/admin/describe-it';
import { adminApi, sent, workspaceOut } from './admin';
import { choose, chosen, mouse } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { renderApp } from './render';

const DOCUMENT = { format: 'open-scheduler.template/1', workspace: { name: 'Lab' }, bookings: [] };
const PREVIEW = {
  workspace: { name: 'Lab', time_zone: 'Europe/Berlin', views: {} },
  resource_types: [{ name: 'Microscope', fields: [], resources: 3 }],
  tree: [],
  booking_types: [],
  quotas: [],
  blocked_periods: [],
  assignments: [],
  samples: 2,
};
const PARAMETERS = [{ key: 'team', label: 'Team name', type: 'text', required: false }];
const MADE = workspaceOut('w-new', 'Lab');
const STORED = 'open-scheduler.setup.a.u-alice';

type Setup = Record<string, unknown>;

function setup(state: string, extra: Setup = {}): Setup {
  return { id: 's-1', state, turn: 1, usage: { input_tokens: 0, output_tokens: 0 }, ...extra };
}

const DONE = setup('done', {
  turn: 2,
  template: DOCUMENT,
  summary: 'A lab with three microscopes.',
  warnings: [{ path: ['template', 'bookings', 1], code: 'template.time_skipped', params: {}, left_out: true }],
  usage: { input_tokens: 20, output_tokens: 10 },
});

/** Answers each GET with the next of `states`; the last repeats. */
function polled(states: Setup[]): Handler {
  let index = 0;
  return () => {
    const answer = states[Math.min(index, states.length - 1)];
    index += 1;
    return json(answer);
  };
}

function api(routes: Record<string, Handler> = {}, on = true) {
  let pluginReads = 0;
  const fake = adminApi({
    'GET /api/v1/plugins': () => {
      pluginReads += 1;
      return json([]);
    },
    'GET /api/v1/templates': () => json([]),
    'GET /api/v1/plugins/ai/status': () => json({ setup: on, booking: false, mcp: false }),
    'POST /api/v1/plugins/ai/setup': () => json({ id: 's-1' }, 202),
    'GET /api/v1/plugins/ai/setup/{setup_id}': polled([DONE]),
    'DELETE /api/v1/plugins/ai/setup/{setup_id}': () => new Response(null, { status: 204 }),
    'POST /api/v1/templates/describe': () =>
      json({ name: 'Lab', description: null, parameters: PARAMETERS, defaults: {}, preview: PREVIEW }),
    'POST /api/v1/templates/apply': (request) => {
      const dry = (request.body as { dry_run?: boolean }).dry_run === true;
      return json({ workspace: MADE, refs: {}, warnings: [], dry_run: dry }, dry ? 200 : 201);
    },
    'GET /api/v1/workspaces/{workspace_id}': () => json(MADE),
    ...routes,
  });
  /** How often the plugins were read: twice, for their UI modules and then their texts. */
  return { ...fake, pluginReads: () => pluginReads };
}

async function describeIt(fake: ReturnType<typeof api>) {
  const app = renderApp('/o/a/admin/advanced/workspaces/new', fake);
  // The plugins' texts start a running setup's reads anew: they are in before one starts, so `polled` counts right.
  await waitFor(() => expect(fake.pluginReads()).toBe(2));
  fireEvent.click(await screen.findByLabelText('Describe it'));
  return app;
}

function write(text = 'A lab with three microscopes') {
  fireEvent.change(screen.getByLabelText('Describe what to schedule'), { target: { value: text } });
  const button = screen.getByRole('button', { name: 'Write it' });
  button.focus(); // as a press does
  fireEvent.click(button);
}

function gets(requests: readonly FakeRequest[]) {
  return sent(requests, 'GET', '/api/v1/plugins/ai/setup/s-1');
}

/** Writes it, and waits until the setup has started. */
async function started(text?: string) {
  write(text);
  await screen.findByText('Waiting for the AI…');
}

async function tick() {
  await vi.advanceTimersByTimeAsync(SETUP_POLL);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Describe it', () => {
  it('is offered only when the AI plugin says setup is on', async () => {
    renderApp('/o/a/admin/advanced/workspaces/new', api({}, false));
    await screen.findByLabelText('An installed template');
    await waitFor(() => expect(screen.queryByLabelText('Describe it')).toBeNull());
  });

  it('posts the description, polls every 2 s with its progress, and shows the done setup to check and create', async () => {
    const fake = api({
      'GET /api/v1/plugins/ai/setup/{setup_id}': polled([
        setup('writing'),
        setup('checking'),
        setup('repairing', { turn: 2 }),
        DONE,
      ]),
    });
    const app = await describeIt(fake);
    expect((screen.getByLabelText('Language of the workspace') as HTMLSelectElement).value).toBe('en');
    expect((screen.getByLabelText('Include a few sample bookings') as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByLabelText('Language of the workspace'), { target: { value: 'de' } });
    fireEvent.click(screen.getByLabelText('Include a few sample bookings'));
    write();
    expect(await screen.findByText('Waiting for the AI…')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/plugins/ai/setup')[0]?.body).toEqual({
      description: 'A lab with three microscopes',
      locale: 'de',
      samples: true,
    });
    expect(gets(fake.requests)).toHaveLength(0);
    await tick();
    expect(await screen.findByText('The AI is writing the template…')).toBeTruthy();
    await tick();
    expect(await screen.findByText('Checking the template…')).toBeTruthy();
    await tick();
    expect(await screen.findByText('Fixing the template (2 of 3)…')).toBeTruthy();
    await tick();
    const summary = await screen.findByText('A lab with three microscopes.');
    expect(within(summary.closest('section') as HTMLElement).getByText('Written by AI')).toBeTruthy();
    expect(getComputedStyle(summary).whiteSpace).toBe('pre-line'); // it keeps its lines
    expect(screen.getByText(/the clocks skip it/)).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'What it makes' })).toBeTruthy();
    expect(screen.getByLabelText('Team name')).toBeTruthy();
    expect((screen.getByLabelText('Add the template’s sample bookings') as HTMLInputElement).checked).toBe(true);
    // The workspace is made in the language chosen for it, as the setup's checks made it.
    expect(sent(fake.requests, 'POST', '/api/v1/templates/describe').map((request) => request.body)).toEqual([
      { template: DOCUMENT, locale: 'de' },
    ]);
    await tick();
    expect(gets(fake.requests)).toHaveLength(4); // done: no more polling
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/advanced/workspaces/w-new'));
    expect(sent(fake.requests, 'POST', '/api/v1/templates/apply').map((request) => request.body)).toEqual([
      { template: DOCUMENT, parameters: {}, samples: true, locale: 'de', dry_run: false },
    ]);
    expect(window.sessionStorage.getItem(STORED)).toBeNull();
  });

  it('takes the workspace’s language from its list with a mouse, and keeps it for another try', async () => {
    mouse();
    const fake = api();
    await describeIt(fake);
    await choose(screen.getByLabelText('Language of the workspace'), 'Deutsch');
    await started();
    expect(sent(fake.requests, 'POST', '/api/v1/plugins/ai/setup')[0]?.body).toMatchObject({ locale: 'de' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop writing' }));
    expect(chosen(await screen.findByLabelText('Language of the workspace'))).toBe('Deutsch');
  });

  it('moves the focus with each phase and says when the setup is written', async () => {
    const fake = api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': polled([setup('writing'), DONE]) });
    await describeIt(fake);
    const statusLine = () => screen.getByRole('status');
    const status = statusLine();
    await started();
    expect(statusLine()).toBe(status); // the same live region, there from the start
    await waitFor(() => expect(document.activeElement).toBe(status));
    await tick();
    await screen.findByText('The AI is writing the template…'); // the next read is due from its answer
    await tick();
    const heading = await screen.findByRole('heading', { name: 'What the AI wrote' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(status.textContent).toBe('The AI wrote the template. Check it below.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Describe what to schedule')));
  });

  it('leaves the focus where the person has gone when the setup is written or fails meanwhile', async () => {
    for (const [last, says] of [
      [DONE, 'What the AI wrote'],
      [setup('failed', { errors: [] }), 'The AI couldn’t write a valid template.'],
    ] as const) {
      const app = await describeIt(
        api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': polled([setup('writing'), last]) }),
      );
      await started();
      await tick();
      await screen.findByText('The AI is writing the template…');
      const elsewhere = screen.getByLabelText('Describe it'); // the choice above what it offers
      elsewhere.focus();
      await tick();
      expect(await screen.findByText(says)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(elsewhere));
      app.unmount();
      window.sessionStorage.clear();
    }
  });

  it('takes the focus back from a button that went with its phase', async () => {
    await describeIt(api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': polled([setup('writing'), DONE]) }));
    await started();
    await tick();
    await screen.findByText('The AI is writing the template…');
    screen.getByRole('button', { name: 'Stop writing' }).focus();
    await tick();
    const heading = await screen.findByRole('heading', { name: 'What the AI wrote' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('downloads the document alone, and "Try again" keeps the description', async () => {
    let saved: Blob | null = null;
    let name = '';
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      saved = blob as Blob;
      return 'blob:test';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    const fake = api();
    await describeIt(fake);
    await started('Three microscopes');
    await tick();
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));
    expect(name).toBe('template.json');
    expect(JSON.parse(await (saved as unknown as Blob).text())).toEqual(DOCUMENT);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((screen.getByLabelText('Describe what to schedule') as HTMLTextAreaElement).value).toBe('Three microscopes');
  });

  it('cancels a running setup, back to the form with the description', async () => {
    const fake = api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': polled([setup('writing')]) });
    await describeIt(fake);
    await started('Three microscopes');
    await tick();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop writing' }));
    await waitFor(() => expect(sent(fake.requests, 'DELETE', '/api/v1/plugins/ai/setup/s-1')).toHaveLength(1));
    expect(((await screen.findByLabelText('Describe what to schedule')) as HTMLTextAreaElement).value).toBe(
      'Three microscopes',
    );
    const before = gets(fake.requests).length;
    await tick();
    expect(gets(fake.requests)).toHaveLength(before);
    expect(window.sessionStorage.getItem(STORED)).toBeNull();
  });

  it('resumes a running setup after a reload, from its id kept for the organization', async () => {
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'Three microscopes', locale: 'en', samples: false }),
    );
    // Not by the count of reads: the plugins' texts, arriving meanwhile, start them anew.
    let now = setup('writing');
    const fake = api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': () => json(now) });
    renderApp('/o/a/admin/advanced/workspaces/new', fake);
    expect(await screen.findByText('The AI is writing the template…')).toBeTruthy();
    expect((screen.getByLabelText('Describe it') as HTMLInputElement).checked).toBe(true);
    now = DONE;
    await tick();
    expect(await screen.findByText('A lab with three microscopes.')).toBeTruthy();
  });

  it.each([
    [
      'the name typed',
      () => fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ops' } }),
      () => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ops'),
    ],
    [
      'the time zone picked with the mouse',
      () => choose(screen.getByLabelText('Time zone', { exact: false }), 'Asia/Tokyo'),
      () => expect(chosen(screen.getByLabelText('Time zone', { exact: false }))).toBe('Asia/Tokyo'),
    ],
    [
      'another start chosen',
      () => fireEvent.click(screen.getByLabelText('A template file')),
      () => expect(screen.getByLabelText('Template file')).toBeTruthy(),
    ],
  ])('keeps %s before the AI’s status is read, and resumes a setup once chosen', async (what, begin, kept) => {
    if (what.includes('mouse')) mouse();
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'Three microscopes', locale: 'en', samples: false }),
    );
    let answer: (response: Response) => void = () => undefined;
    // Made before the request, so that it can be answered whenever the request arrives.
    const status = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    renderApp('/o/a/admin/advanced/workspaces/new', api({ 'GET /api/v1/plugins/ai/status': () => status }));
    await screen.findByLabelText('Name');
    await begin();
    answer(json({ setup: true, booking: false, mcp: false }));
    const choice = (await screen.findByLabelText('Describe it')) as HTMLInputElement;
    await act(tick); // the choice shows a moment before a setup would be resumed
    kept();
    expect(choice.checked).toBe(false);
    fireEvent.click(choice);
    expect(await screen.findByText('A lab with three microscopes.')).toBeTruthy();
  });

  it('keeps a setup for the person who started it: another person signed in on the tab doesn’t get it', async () => {
    window.sessionStorage.setItem(
      'open-scheduler.setup.a.u-bob',
      JSON.stringify({ id: 's-1', description: 'Bob’s lab', locale: 'en', samples: false }),
    );
    const fake = api();
    renderApp('/o/a/admin/advanced/workspaces/new', fake);
    const choice = (await screen.findByLabelText('Describe it')) as HTMLInputElement;
    await tick();
    expect(choice.checked).toBe(false);
    fireEvent.click(choice);
    expect((screen.getByLabelText('Describe what to schedule') as HTMLTextAreaElement).value).toBe('');
    expect(gets(fake.requests)).toHaveLength(0);
  });

  it('says why a running setup can’t be read: a refusal ends it, a failing server is tried again', async () => {
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'Three microscopes', locale: 'en', samples: false }),
    );
    let failing = true; // until the page has said so, however often it reads
    const fake = api({
      'GET /api/v1/plugins/ai/setup/{setup_id}': () => (failing ? refused(503, 'server.unavailable') : json(DONE)),
    });
    renderApp('/o/a/admin/advanced/workspaces/new', fake);
    expect(await screen.findByRole('alert')).toBeTruthy(); // the failing server, while it's tried again
    expect(screen.getByText('Waiting for the AI…')).toBeTruthy();
    failing = false;
    await tick();
    expect(await screen.findByText('A lab with three microscopes.')).toBeTruthy();
  });

  it('ends a setup the server refuses to show, saying why, back to the description', async () => {
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'Three microscopes', locale: 'en', samples: false }),
    );
    renderApp(
      '/o/a/admin/advanced/workspaces/new',
      api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': () => refused(403, 'forbidden') }),
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(((await screen.findByLabelText('Describe what to schedule')) as HTMLTextAreaElement).value).toBe(
      'Three microscopes',
    );
    expect(window.sessionStorage.getItem(STORED)).toBeNull();
  });

  it('says a setup expired, keeps the description, and offers to write it again', async () => {
    window.sessionStorage.setItem(
      STORED,
      JSON.stringify({ id: 's-1', description: 'Three microscopes', locale: 'de', samples: true }),
    );
    renderApp(
      '/o/a/admin/advanced/workspaces/new',
      api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': () => refused(404, 'ai.setup_not_found') }),
    );
    expect(await screen.findByText("This setup doesn't exist, or it expired.")).toBeTruthy();
    expect((screen.getByLabelText('Describe what to schedule') as HTMLTextAreaElement).value).toBe('Three microscopes');
    expect((screen.getByLabelText('Language of the workspace') as HTMLSelectElement).value).toBe('de');
    expect(screen.getByRole('button', { name: 'Write it' })).toBeTruthy();
    expect(window.sessionStorage.getItem(STORED)).toBeNull();
  });

  it('says when the AI couldn’t write a valid template, with each error at its place, and offers its draft', async () => {
    let name = '';
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    const failed = setup('failed', {
      turn: 3,
      errors: [{ path: ['template', 'resources', 0, 'name'], code: 'field.required', params: {} }],
      template_draft: DOCUMENT,
    });
    await describeIt(api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': polled([failed]) }));
    await started();
    await tick();
    expect(await screen.findByText('The AI couldn’t write a valid template.')).toBeTruthy();
    expect(screen.getByText('“name” is required. (resources.0.name)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download what it wrote' }));
    expect(name).toBe('template.json');
  });

  it('says why a setup can’t start, such as the throttle', async () => {
    await describeIt(api({ 'POST /api/v1/plugins/ai/setup': () => refused(429, 'ai.throttled') }));
    write();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many AI requests in a short time; try again in a few minutes.',
    );
  });

  it('stops polling when the page is left', async () => {
    const fake = api({ 'GET /api/v1/plugins/ai/setup/{setup_id}': polled([setup('writing')]) });
    const app = await describeIt(fake);
    await started();
    await tick();
    await screen.findByText('The AI is writing the template…');
    const before = gets(fake.requests).length;
    app.unmount();
    await tick();
    await tick();
    expect(gets(fake.requests)).toHaveLength(before);
  });
});
