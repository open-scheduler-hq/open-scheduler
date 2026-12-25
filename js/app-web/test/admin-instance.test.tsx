/** The instance's settings and email. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstanceOut, SmtpOut } from '../src/api/types';
import { me } from './account';
import { cancelConfirmation, confirmPassword, onceRefused, sent } from './admin';
import { choose, chosen, mouse } from './controls';
import { type FakeRequest, type Handler, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const INSTANCE: InstanceOut = {
  instance_name: 'Open Scheduler',
  sign_up: 'closed',
  organization_creation: 'instance_admins',
};

function smtpOut(overrides: Partial<SmtpOut> = {}): SmtpOut {
  return {
    source: 'saved',
    host: 'smtp.x.example',
    port: 587,
    security: 'starttls',
    username: 'mailer',
    password_set: true,
    from: 'Scheduler <scheduler@x.example>',
    ...overrides,
  };
}

/** An instance admin's API; `name` is what the status says, changed by a saved name. */
function api(routes: Record<string, Handler> = {}, smtp: SmtpOut = smtpOut()) {
  const state = { name: 'Open Scheduler' };
  const session = sessionOut({ instance_admin: true });
  const app = apiFor(session, statusOut(), {
    'GET /api/app/v1/status': () => json(statusOut({ instance_name: state.name })),
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: false }),
    'GET /api/app/v1/me': () => json(me({ id: 'u-alice', email: 'alice@x.example', totp: false })),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    'GET /api/app/v1/instance': () => json({ ...INSTANCE, instance_name: state.name }),
    'PATCH /api/app/v1/instance': (request) => {
      const body = request.body as Partial<InstanceOut>;
      if (body.instance_name) state.name = body.instance_name;
      return json({ ...INSTANCE, ...body });
    },
    'GET /api/app/v1/instance/smtp': () => json(smtp),
    ...routes,
  });
  return app;
}

function statusReads(requests: readonly FakeRequest[]): number {
  return sent(requests, 'GET', '/api/app/v1/status').length;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the instance's settings", () => {
  it('send only what changed, and the header shows a new name', async () => {
    const app = api();
    renderApp('/admin/settings', app);
    const name = await screen.findByLabelText('Instance name');
    fireEvent.change(name, { target: { value: 'Lab Scheduler' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance').map((request) => request.body)).toEqual([
      { instance_name: 'Lab Scheduler' },
    ]);
    await waitFor(() => expect(within(screen.getByRole('banner')).getByText('Lab Scheduler')).toBeTruthy());
  });

  it('set sign-up and who creates organizations', async () => {
    const app = api();
    renderApp('/admin/settings', app);
    fireEvent.change(await screen.findByLabelText('Sign-up'), { target: { value: 'open' } });
    fireEvent.change(screen.getByLabelText('Who creates organizations'), { target: { value: 'everyone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance').map((request) => request.body)).toEqual([
      { sign_up: 'open', organization_creation: 'everyone' },
    ]);
  });

  it('are set with a mouse, both picked from their lists', async () => {
    mouse();
    const app = api();
    renderApp('/admin/settings', app);
    await choose(await screen.findByLabelText('Sign-up'), 'Open: anyone can create an account');
    await choose(screen.getByLabelText('Who creates organizations'), 'Everyone signed in');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance').map((request) => request.body)).toEqual([
      { sign_up: 'open', organization_creation: 'everyone' },
    ]);
  });

  it('ask the admin to confirm it is them, then send the same change again', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/admin/settings',
      api({
        'PATCH /api/app/v1/instance': onceRefused(
          (request) => json({ ...INSTANCE, ...(request.body as object) }),
          seen,
        ),
      }),
    );
    fireEvent.change(await screen.findByLabelText('Sign-up'), { target: { value: 'open' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await confirmPassword();
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(seen.map((request) => request.body)).toEqual([{ sign_up: 'open' }, { sign_up: 'open' }]);
  });

  it('keep the form as it was when the confirmation is cancelled', async () => {
    renderApp('/admin/settings', api({ 'PATCH /api/app/v1/instance': () => refused(403, 'reauth.required') }));
    const signUp = (await screen.findByLabelText('Sign-up')) as HTMLSelectElement;
    fireEvent.change(signUp, { target: { value: 'open' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await cancelConfirmation();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((screen.getByLabelText('Sign-up') as HTMLSelectElement).value).toBe('open');
    expect(screen.queryByText('Saved.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe("the instance's email", () => {
  it("shows the environment's settings read-only, with the test", async () => {
    renderApp('/admin/email', api({}, smtpOut({ source: 'environment', password_set: true })));
    expect(await screen.findByText('smtp.x.example')).toBeTruthy();
    expect(screen.getByText(/environment sets the email server/i)).toBeTruthy();
    expect(screen.queryByLabelText('Host')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send a test email' })).toBeTruthy();
  });

  it('shows the saved settings in the form, the password empty', async () => {
    renderApp('/admin/email', api());
    const host = (await screen.findByLabelText('Host')) as HTMLInputElement;
    expect(host.value).toBe('smtp.x.example');
    expect((screen.getByLabelText('Port') as HTMLInputElement).value).toBe('587');
    expect((screen.getByLabelText('Security') as HTMLSelectElement).value).toBe('starttls');
    const username = screen.getByLabelText('Username') as HTMLInputElement;
    expect(username.value).toBe('mailer');
    expect(username.getAttribute('autocomplete')).toBe('off');
    const password = screen.getByLabelText('Password') as HTMLInputElement;
    expect(password.value).toBe('');
    expect(password.getAttribute('autocomplete')).toBe('new-password');
    expect(
      screen.getByText(
        'A password is set; leave this empty to keep it while the host, port and username stay the same.',
      ),
    ).toBeTruthy();
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('Scheduler <scheduler@x.example>');
  });

  it('saves without the password when it is left empty, with it when typed, and empties it after', async () => {
    const app = api({ 'PUT /api/app/v1/instance/smtp': () => json(smtpOut()) });
    renderApp('/admin/email', app);
    const before = statusReads(app.requests);
    // The host and username stay: the server keeps a password left out only then.
    fireEvent.change(await screen.findByLabelText('From'), { target: { value: 'Planner <planner@x.example>' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    // The saved form is drawn again, so the focus goes to what says it's saved.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Saved.'));
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'hunter2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent(app.requests, 'PUT', '/api/app/v1/instance/smtp')).toHaveLength(2));
    const [first, second] = sent(app.requests, 'PUT', '/api/app/v1/instance/smtp').map(
      (request) => request.body as Record<string, unknown>,
    );
    expect(first).toEqual({
      host: 'smtp.x.example',
      port: 587,
      security: 'starttls',
      username: 'mailer',
      from: 'Planner <planner@x.example>',
    });
    expect(second?.password).toBe('hunter2');
    await waitFor(() => expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe(''));
    expect(statusReads(app.requests)).toBeGreaterThan(before);
  });

  it('is set with a mouse, the security picked from its list', async () => {
    mouse();
    const app = api({ 'PUT /api/app/v1/instance/smtp': () => json(smtpOut({ security: 'tls', port: 465 })) });
    renderApp('/admin/email', app);
    const security = await screen.findByLabelText('Security');
    expect(chosen(security)).toBe('STARTTLS');
    await choose(security, 'TLS');
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '465' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PUT', '/api/app/v1/instance/smtp').map((request) => request.body)).toMatchObject([
      { security: 'tls', port: 465 },
    ]);
  });

  it('shows a refused setting at its field', async () => {
    renderApp(
      '/admin/email',
      api({
        'PUT /api/app/v1/instance/smtp': () =>
          json(
            {
              type: 'about:blank',
              title: 'Unprocessable',
              status: 422,
              code: 'validation_failed',
              detail: '',
              params: {},
              errors: [{ code: 'smtp.host_invalid', path: ['body', 'host'], params: {} }],
            },
            422,
          ),
      }),
    );
    fireEvent.change(await screen.findByLabelText('Host'), { target: { value: 'https://x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByLabelText('Host').getAttribute('aria-invalid')).toBe('true'));
  });

  it('offers the form when nothing is set', async () => {
    renderApp(
      '/admin/email',
      api(
        {},
        smtpOut({
          source: 'none',
          host: null,
          port: null,
          security: null,
          username: null,
          from: null,
          password_set: false,
        }),
      ),
    );
    const host = (await screen.findByLabelText('Host')) as HTMLInputElement;
    expect(host.value).toBe('');
    expect(
      screen.queryByText(
        'A password is set; leave this empty to keep it while the host, port and username stay the same.',
      ),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('removes the saved settings after asking, through the confirmation', async () => {
    const seen: FakeRequest[] = [];
    const app = api({
      'DELETE /api/app/v1/instance/smtp': onceRefused(() => new Response(null, { status: 204 }), seen),
    });
    renderApp('/admin/email', app);
    await screen.findByLabelText('Host');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove the email settings' }));
    await confirmPassword();
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(await screen.findByText('The email settings were removed.')).toBeTruthy();
    // The form shows nothing of the removed settings, and I3: the focus is on what says so.
    expect((screen.getByLabelText('Host') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Username') as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('The email settings were removed.'));
  });

  it('sends a test email to the admin', async () => {
    renderApp('/admin/email', api({ 'POST /api/app/v1/instance/smtp/test': () => json({ to: 'alice@x.example' }) }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send a test email' }));
    expect(await screen.findByText('A test email went to alice@x.example.')).toBeTruthy();
  });

  it("shows a refused test's text", async () => {
    renderApp(
      '/admin/email',
      api({
        'POST /api/app/v1/instance/smtp/test': () => refused(502, 'smtp.failed', { params: { reply: '550 no' } }),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send a test email' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/didn.t accept the email/);
  });
});
