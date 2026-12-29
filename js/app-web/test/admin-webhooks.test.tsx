/**
 * The webhooks in the admin area: the list's summaries and Delete; a new one in a dialog over it, its secret shown once
 * on the page and kept nowhere; a webhook's page (what it sends, and its dialog, which sends only what changed and
 * never the secret; ping, rotate, the attempts); and where refusals land.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi, keptBeyondThePage, sent, workspaceOut } from './admin';
import { wayBack } from './back';
import { type Handler, json, refused } from './fake-api';
import { renderApp, sessionOut } from './render';

const TYPES = [
  { kind: 'resource', actions: ['created', 'updated', 'deleted'] },
  { kind: 'booking', actions: ['created', 'updated', 'deleted', 'approved', 'declined', 'cancelled'] },
];
const SECRET = 'whsec_k3y-sh0wn-0nce';

function webhookOut(overrides: Record<string, unknown> = {}) {
  return {
    id: 'h-1',
    url: 'https://hooks.example/os',
    events: ['booking.*', 'resource.created'],
    workspace_ids: [],
    include_private: false,
    active: true,
    description: null,
    metadata: {},
    external_id: null,
    secret_rotated_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const ALL = webhookOut();
const LIMITED = webhookOut({
  id: 'h-2',
  url: 'https://lab.example/in',
  events: ['*'],
  workspace_ids: ['w-lab', 'w-gone'],
  include_private: true,
  active: false,
});

function attempt(overrides: Record<string, unknown>) {
  return {
    id: 'a-1',
    webhook_id: 'h-1',
    message_id: 'm-1',
    type: 'booking.created',
    attempt: 1,
    attempted_at: '2026-12-08T09:00:00Z',
    duration_ms: 120,
    status_code: 200,
    error: null,
    error_code: null,
    error_params: {},
    response: null,
    succeeded: true,
    private: false,
    ...overrides,
  };
}

function api(routes: Record<string, Handler> = {}) {
  return adminApi({
    'GET /api/v1/event-types': () => json(TYPES),
    'GET /api/v1/workspaces': () =>
      json({ items: [workspaceOut('w-team', 'Team'), workspaceOut('w-lab', 'Lab')], next_cursor: null, actions: {} }),
    'GET /api/v1/webhooks': () => json({ items: [ALL, LIMITED], next_cursor: null }),
    'GET /api/v1/webhooks/{webhook_id}': (request) => {
      const found = [ALL, LIMITED].find((item) => item.id === request.params.webhook_id);
      return found ? json(found) : refused(404, 'not_found');
    },
    'GET /api/v1/webhooks/{webhook_id}/attempts': () => json({ items: [], next_cursor: null }),
    ...routes,
  });
}

function cells(url: string): (string | null)[] {
  const row = screen.getByRole('link', { name: url }).closest('tr') as HTMLElement;
  return [...row.querySelectorAll('td')].slice(0, 4).map((cell) => cell.textContent);
}

const newWebhook = () => screen.findByRole('dialog', { name: 'New webhook' });

/** A webhook's fields, opened from its page. */
async function openEdit(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const dialog = await screen.findByRole('dialog', { name: /^Edit / });
  await within(dialog).findByLabelText('URL'); // once the events and workspaces it offers are read
  return dialog;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the webhooks in the admin area', () => {
  it('lists each with a summary of its events, workspaces and private details', async () => {
    renderApp('/o/a/admin/webhooks', api());
    await screen.findByRole('link', { name: 'https://lab.example/in' });
    expect(cells('https://hooks.example/os')).toEqual([
      'https://hooks.example/os',
      'Bookings, Resources',
      'Every workspace',
      'No',
    ]);
    expect(cells('https://lab.example/in')).toEqual(['https://lab.example/in', 'Every event', '2 workspaces', 'Yes']);
    // An address breaks after a slash.
    expect(
      screen.getByRole('link', { name: 'https://hooks.example/os' }).querySelectorAll('[aria-hidden]'),
    ).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'https://hooks.example/os' }).getAttribute('href')).toBe(
      '/o/a/admin/webhooks/h-1',
    );
    expect(screen.getByRole('link', { name: 'New webhook' }).getAttribute('href')).toBe('/o/a/admin/webhooks/new');
  });

  it('says of each how its last delivery went, that nothing was sent yet, or that it is off', async () => {
    const minutes = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const fake = api({
      'GET /api/v1/webhooks': () =>
        json({
          items: [
            ALL,
            { ...ALL, id: 'h-2', url: 'https://failing.example/in' },
            { ...ALL, id: 'h-3', url: 'https://new.example/in', created_at: minutes(60) },
            { ...LIMITED, id: 'h-4' },
            { ...ALL, id: 'h-5', url: 'https://quiet.example/in', created_at: '2026-01-01T09:00:00Z' },
          ],
          next_cursor: null,
        }),
      'GET /api/v1/webhooks/{webhook_id}/attempts': (request) => {
        const last: Record<string, unknown[]> = {
          'h-1': [attempt({ attempted_at: minutes(5) })],
          'h-2': [attempt({ attempted_at: minutes(3), succeeded: false, status_code: 404 })],
          // The server switches one off itself that has failed for a day: then why matters most.
          'h-4': [attempt({ attempted_at: minutes(2), succeeded: false, status_code: 410 })],
        };
        return json({ items: last[request.params.webhook_id as string] ?? [], next_cursor: null });
      },
    });
    renderApp('/o/a/admin/webhooks', fake);
    const last = (url: string) =>
      screen.getByRole('link', { name: url }).closest('tr')?.querySelectorAll('td')[4]?.textContent;
    await screen.findByRole('link', { name: ALL.url });
    await waitFor(() => expect(last(ALL.url)).toBe('Delivered 5 minutes ago'));
    await waitFor(() => expect(last('https://failing.example/in')).toBe('Failed 3 minutes ago404'));
    await waitFor(() => expect(last('https://new.example/in')).toBe('Nothing sent yet.'));
    await waitFor(() => expect(last(LIMITED.url)).toBe('Switched offFailed 2 minutes ago410'));
    // The server keeps the attempts for 30 days: an older webhook may have sent something before.
    await waitFor(() => expect(last('https://quiet.example/in')).toBe('Nothing sent in the last 30 days.'));
    const reads = sent(fake.requests, 'GET', '/api/v1/webhooks/h-1/attempts');
    expect(reads.map((read) => read.query.get('limit'))).toEqual(['1']);
  });

  it('deletes one from its row', async () => {
    const fake = api({ 'DELETE /api/v1/webhooks/{webhook_id}': () => new Response(null, { status: 204 }) });
    renderApp('/o/a/admin/webhooks', fake);
    const row = (await screen.findByRole('link', { name: 'https://lab.example/in' })).closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Delete this webhook' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'https://lab.example/in' })).toBeNull());
    expect(sent(fake.requests, 'DELETE', '/api/v1/webhooks/h-2')).toHaveLength(1);
  });

  it('creates one over the list and shows its secret once, kept nowhere but on the page', async () => {
    const made = webhookOut({ id: 'h-new', url: 'https://hooks.example/new' });
    const fake = api({
      'POST /api/v1/webhooks': (request) => json({ ...made, ...(request.body as object), secret: SECRET }, 201),
      'GET /api/v1/webhooks/{webhook_id}': () => json(made),
    });
    const app = renderApp('/o/a/admin/webhooks', fake);
    const table = await screen.findByRole('table', { name: 'Webhooks' });
    fireEvent.click(screen.getByRole('link', { name: 'New webhook' }));
    const dialog = await newWebhook();
    expect(app.location()).toBe('/o/a/admin/webhooks/new');
    fireEvent.change(await within(dialog).findByLabelText('URL'), {
      target: { value: ' https://hooks.example/new ' },
    });
    fireEvent.click(within(dialog).getByLabelText('Every event'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create webhook' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(app.location()).toBe('/o/a/admin/webhooks');
    expect(screen.getByText('Webhook created.')).toBeTruthy();
    // The dialog has gone and the page has the secret, with the focus on it: closing took nothing away.
    const secret = screen.getByLabelText('Signing secret') as HTMLInputElement;
    expect(secret.value).toBe(SECRET);
    expect(secret.readOnly && !secret.disabled).toBe(true); // it can be selected by hand where it can't be copied
    await waitFor(() => expect(document.activeElement).toBe(secret));
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(screen.getByText('Copy it now: it isn’t shown again.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/webhooks')[0]?.body).toEqual({
      url: 'https://hooks.example/new',
      events: ['*'],
      workspace_ids: [],
      include_private: false,
      active: true,
      description: null,
    });
    expect(keptBeyondThePage(app.location())).not.toContain(SECRET);
    // The list never went away and has the new one; the way to its page is there, without the secret.
    expect(table.isConnected).toBe(true);
    fireEvent.click(within(table).getByRole('link', { name: 'https://hooks.example/new' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/admin/webhooks/h-new'));
    await screen.findByRole('button', { name: 'Send a ping' });
    expect(document.body.textContent?.includes(SECRET)).toBe(false);
    expect([...document.querySelectorAll('input')].map((input) => input.value)).not.toContain(SECRET);
  });

  it('keeps the secret on the page while another one is begun and given up', async () => {
    const fake = api({
      'POST /api/v1/webhooks': (request) =>
        json({ ...webhookOut({ id: 'h-new' }), ...(request.body as object), secret: SECRET }, 201),
    });
    renderApp('/o/a/admin/webhooks/new', fake);
    const dialog = await newWebhook();
    fireEvent.change(await within(dialog).findByLabelText('URL'), { target: { value: 'https://hooks.example/new' } });
    fireEvent.click(within(dialog).getByLabelText('Every event'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create webhook' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(await screen.findByRole('link', { name: 'New webhook' }));
    const again = await newWebhook();
    expect(screen.queryByText('Webhook created.')).toBeNull();
    fireEvent.click(within(again).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((screen.getByLabelText('Signing secret') as HTMLInputElement).value).toBe(SECRET);
  });

  it('shows what one sends, and to which workspaces', async () => {
    const some = { ...ALL, description: 'The door displays' };
    const app = renderApp(
      '/o/a/admin/webhooks/h-1',
      api({ 'GET /api/v1/webhooks/{webhook_id}': (r) => json(r.params.webhook_id === 'h-2' ? LIMITED : some) }),
    );
    const facts = async () => {
      await screen.findByRole('button', { name: 'Send a ping' });
      const list = document.querySelector('main dl');
      return [...(list?.children ?? [])].map((line) => line.textContent);
    };
    expect(await facts()).toEqual([
      'Events',
      'Bookings: All events',
      'Resources: Created',
      'Workspaces',
      'Every workspace',
      'Private details',
      'No',
      'Active',
      'Yes',
    ]);
    expect(screen.getByText('The door displays')).toBeTruthy();
    await app.go('/o/a/admin/webhooks/h-2');
    await screen.findByRole('heading', { level: 1, name: LIMITED.url });
    expect(await facts()).toEqual([
      'Events',
      'Every event',
      'Workspaces',
      'Lab, A workspace you can’t see or that’s gone',
      'Private details',
      'Yes',
      'Active',
      'No',
    ]);
  });

  it('sends only what changed, never the secret, keeps workspaces it doesn’t show, and starts again from the answer', async () => {
    let stored = LIMITED;
    const fake = api({
      'GET /api/v1/webhooks/{webhook_id}': () => json(stored),
      'PATCH /api/v1/webhooks/{webhook_id}': (request) => {
        stored = { ...stored, ...(request.body as object) };
        return json(stored);
      },
    });
    renderApp('/o/a/admin/webhooks/h-2', fake);
    let dialog = await openEdit();
    expect(within(dialog).getByLabelText('A workspace you can’t see or that’s gone')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('URL'), { target: { value: 'https://lab.example/v2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'https://lab.example/v2' })).toBeTruthy();
    dialog = await openEdit();
    expect(screen.queryByText('Saved.')).toBeNull();
    fireEvent.click(within(dialog).getByLabelText('Every workspace'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH', '/api/v1/webhooks/h-2')).toHaveLength(2));
    expect(sent(fake.requests, 'PATCH', '/api/v1/webhooks/h-2').map((request) => request.body)).toEqual([
      { url: 'https://lab.example/v2' },
      { workspace_ids: [] },
    ]);
  });

  it('sends nothing when nothing was changed, and says so', async () => {
    const fake = api();
    renderApp('/o/a/admin/webhooks/h-2', fake);
    const dialog = await openEdit();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Nothing changed.')).toBeTruthy();
    expect(sent(fake.requests, 'PATCH', '/api/v1/webhooks/h-2')).toEqual([]);
  });

  it('says what private details need when they’re refused', async () => {
    const fake = api({ 'PATCH /api/v1/webhooks/{webhook_id}': () => refused(403, 'forbidden') });
    renderApp('/o/a/admin/webhooks/h-1', fake);
    const dialog = await openEdit();
    fireEvent.click(within(dialog).getByLabelText('Include private details'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const summary = await within(dialog).findByRole('alert');
    expect(summary.textContent).toContain(
      'Private details, or turning on a webhook that has them, need permission to see private details in every workspace it reaches.',
    );
  });

  it('places a refused address at the URL and an unknown pattern at the events', async () => {
    const fake = api({
      'POST /api/v1/webhooks': () =>
        refused(422, 'validation_failed', {
          errors: [
            { path: ['body', 'url'], code: 'webhook.url_invalid', params: { reason: 'scheme' } },
            { path: ['body', 'events', 0], code: 'value.invalid', params: { reason: 'unknown_pattern' } },
          ],
        }),
    });
    renderApp('/o/a/admin/webhooks/new', fake);
    const dialog = await newWebhook();
    const url = await within(dialog).findByLabelText('URL');
    fireEvent.change(url, { target: { value: 'ftp://hooks.example' } });
    fireEvent.click(within(dialog).getByLabelText('Every event'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create webhook' }));
    await waitFor(() => expect(url.getAttribute('aria-invalid')).toBe('true'));
    expect(within(dialog).getByText('Enter an http or https address, without a user name or password.')).toBeTruthy();
    const events = within(dialog).getByRole('group', { name: 'Events' });
    expect(events.getAttribute('aria-invalid')).toBe('true');
    expect(within(events).getByText('This isn’t an event type that exists.')).toBeTruthy();
  });

  it('sends a ping and says it’s on its way', async () => {
    const fake = api({
      'POST /api/v1/webhooks/{webhook_id}/ping': () => json({ message_id: 'm-ping' }, 202),
    });
    renderApp('/o/a/admin/webhooks/h-1', fake);
    const ping = await screen.findByRole('button', { name: 'Send a ping' });
    fireEvent.click(ping);
    const said = await screen.findByText('A ping is on its way; it shows below in a moment.');
    // Said over the attempts, right under the button: not at the top of the page, a screen away.
    expect(said.closest('section')?.previousElementSibling).toBe(ping.closest('section'));
    expect(sent(fake.requests, 'POST', '/api/v1/webhooks/h-1/ping')).toHaveLength(1);
  });

  it('reads the attempts until the ping it sent is among them', async () => {
    let reads = 0;
    let pinged = 0;
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const fake = api({
      'POST /api/v1/webhooks/{webhook_id}/ping': () => {
        pinged = reads;
        return json({ message_id: 'm-ping' }, 202);
      },
      // The delivery is a job: it takes a moment.
      'GET /api/v1/webhooks/{webhook_id}/attempts': () => {
        reads += 1;
        const there = pinged > 0 && reads >= pinged + 2;
        return json({ items: there ? [attempt({ message_id: 'm-ping', type: 'ping' })] : [], next_cursor: null });
      },
    });
    renderApp('/o/a/admin/webhooks/h-1', fake);
    await screen.findByText('Nothing sent in the last 30 days.');
    fireEvent.click(await screen.findByRole('button', { name: 'Send a ping' }));
    const row = (await screen.findByText('ping', { selector: 'td *, td' }, { timeout: 4000 })).closest('tr');
    await waitFor(() => expect(scrolled.mock.contexts).toContain(row));
    expect(screen.getByText('The ping was delivered.')).toBeTruthy();
    const after = reads;
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(reads).toBe(after); // and no longer
  });

  it('waits for a receiver that never answers, whose failure comes after the server’s time limit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let pinged = Number.POSITIVE_INFINITY;
    let answers = true;
    const fake = api({
      'POST /api/v1/webhooks/{webhook_id}/ping': () => {
        pinged = Date.now();
        return json({ message_id: `m-${pinged}` }, 202);
      },
      'GET /api/v1/webhooks/{webhook_id}/attempts': () => {
        const failed = attempt({
          message_id: `m-${pinged}`,
          succeeded: false,
          status_code: null,
          error: 'no answer within 60 seconds',
        });
        return json({ items: answers && Date.now() > pinged + 62_000 ? [failed] : [], next_cursor: null });
      },
    });
    renderApp('/o/a/admin/webhooks/h-1', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Send a ping' }));
    await screen.findByText('A ping is on its way; it shows below in a moment.');
    await act(() => vi.advanceTimersByTimeAsync(70_000));
    expect(await screen.findByText('The ping failed: no answer within 60 seconds')).toBeTruthy();
    // And one of which nothing comes at all: the page stops looking, and says so.
    answers = false;
    fireEvent.click(screen.getByRole('button', { name: 'Send a ping' }));
    await screen.findByText('A ping is on its way; it shows below in a moment.');
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    // Said once its last look has been answered, which takes real time.
    expect(await screen.findByText('The ping is still on its way. “Reload” shows later how it went.')).toBeTruthy();
    const looks = () => sent(fake.requests, 'GET', '/api/v1/webhooks/h-1/attempts').length;
    const before = looks();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(looks()).toBe(before);
  });

  it.each([
    ['en', 'No answer within 60 seconds', 'The certificate was refused: certificate has expired'],
    ['de', 'Keine Antwort innerhalb von 60 Sekunden', 'Das Zertifikat wurde abgelehnt: certificate has expired'],
  ] as const)(
    'says in %s why there was no answer, in the list and among the attempts',
    async (locale, late, distrusted) => {
      const failed = (overrides: Record<string, unknown>) =>
        attempt({ succeeded: false, status_code: null, ...overrides });
      const items = [
        failed({
          id: 'a-1',
          error: 'no answer within 60 seconds',
          error_code: 'webhook.timeout',
          error_params: { seconds: 60 },
        }),
        failed({
          id: 'a-2',
          error: 'the certificate was refused: certificate has expired',
          error_code: 'webhook.certificate',
          error_params: { reason: 'certificate has expired' },
        }),
      ];
      const session = sessionOut();
      session.user.locale = locale;
      const fake = api({
        'GET /api/app/v1/session': () => json(session),
        'GET /api/v1/webhooks/{webhook_id}/attempts': () => json({ items, next_cursor: null }),
      });
      const app = renderApp('/o/a/admin/webhooks', fake);
      expect((await screen.findAllByText(late)).length).toBeGreaterThan(0);
      await app.go('/o/a/admin/webhooks/h-1');
      expect(await screen.findByText(distrusted)).toBeTruthy();
      expect(screen.getByText(late)).toBeTruthy();
    },
  );

  it('rotates the secret only once asked, and shows the new one', async () => {
    const fake = api({
      'POST /api/v1/webhooks/{webhook_id}/rotate-secret': () => json({ ...ALL, secret: SECRET }),
    });
    const app = renderApp('/o/a/admin/webhooks/h-1', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Rotate the secret' }));
    expect(screen.getByText('The old secret stops working at once.')).toBeTruthy();
    expect(sent(fake.requests, 'POST', '/api/v1/webhooks/h-1/rotate-secret')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Rotate it' }));
    await waitFor(() => expect((screen.getByLabelText('Signing secret') as HTMLInputElement).value).toBe(SECRET));
    expect(sent(fake.requests, 'POST', '/api/v1/webhooks/h-1/rotate-secret')).toHaveLength(1);
    expect(keptBeyondThePage(app.location())).not.toContain(SECRET);
  });

  it('forgets a rotated secret when another webhook’s page opens in its place', async () => {
    const fake = api({
      'GET /api/v1/webhooks/{webhook_id}': (request) => json(request.params.webhook_id === 'h-2' ? LIMITED : ALL),
      'POST /api/v1/webhooks/{webhook_id}/rotate-secret': () => json({ ...ALL, secret: SECRET }),
    });
    const app = renderApp('/o/a/admin/webhooks/h-1', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Rotate the secret' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rotate it' }));
    await waitFor(() => expect((screen.getByLabelText('Signing secret') as HTMLInputElement).value).toBe(SECRET));
    await app.go('/o/a/admin/webhooks/h-2');
    expect(await screen.findByRole('heading', { level: 1, name: 'https://lab.example/in' })).toBeTruthy();
    expect(screen.queryByLabelText('Signing secret')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('lists its recent attempts, with more on request and again on Reload', async () => {
    let reads = 0;
    const fake = api({
      'GET /api/v1/webhooks/{webhook_id}/attempts': (request) => {
        reads += 1;
        return request.query.get('cursor') === 'c2'
          ? json({ items: [attempt({ id: 'a-4', attempt: 3, response: 'Accepted' })], next_cursor: null })
          : json({
              items: [
                attempt({ id: 'a-1', response: 'OK\nsecond line' }),
                attempt({
                  id: 'a-2',
                  succeeded: false,
                  status_code: null,
                  error: 'timeout',
                  duration_ms: 10000,
                  attempt: 2,
                }),
                attempt({ id: 'a-3', private: true, response: null, status_code: 500, succeeded: false }),
              ],
              next_cursor: 'c2',
            });
      },
    });
    renderApp('/o/a/admin/webhooks/h-1', fake);
    const table = await screen.findByRole('table', { name: 'Recent attempts' });
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(4));
    const row = (n: number) =>
      [...(within(table).getAllByRole('row')[n]?.querySelectorAll('td') ?? [])]
        .slice(1)
        .map((cell) => cell.textContent);
    expect(row(1)).toEqual(['booking.created', '1', '200', '120 ms', 'Succeeded', 'OK']);
    expect(row(2)).toEqual(['booking.created', '2', 'timeout', '10,000 ms', 'Failed', '']);
    expect(row(3)).toEqual(['booking.created', '1', '500', '120 ms', 'Failed', 'Hidden: private details']);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(5));
    const before = reads;
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(reads).toBe(before + 1));
  });

  it('says a webhook that’s gone is gone', async () => {
    renderApp('/o/a/admin/webhooks/h-nope', api());
    expect(await screen.findByText('This webhook is gone.')).toBeTruthy();
    expect(wayBack('Back to Webhooks')).toBe('/o/a/admin/webhooks');
  });
});
