import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

function settingUp(answer: () => Response) {
  const state = { done: false };
  const api = apiFor(null, undefined, {
    'GET /api/app/v1/status': () => json(statusOut({ setup_required: !state.done })),
    'GET /api/app/v1/session': () =>
      state.done
        ? json(sessionOut({ organizations: [{ id: 'o-acme', name: 'Acme' }], current_organization: 'o-acme' }))
        : refused(401, 'auth.required'),
    'POST /api/app/v1/setup': answer,
  });
  return { api, state };
}

function fill() {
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
}

describe('the setup screen', () => {
  it('sends every field, then goes on at the organization’s start page', async () => {
    const run = settingUp(() => {
      run.state.done = true;
      return json({ status: 'signed_in', csrf_token: 'token-1' });
    });
    const app = renderApp('/setup', run.api);
    await screen.findByRole('heading', { level: 1, name: 'Set up Open Scheduler' });
    fill();
    // The first run goes on at the organization's start page (M10 spec §8.1), where a reload resumes.
    await waitFor(() => expect(app.location()).toBe('/o/o-acme/start'));
    expect(run.api.requests.find((request) => request.path === '/api/app/v1/setup')?.body).toEqual({
      code: 'DEV0-DEV0-DEV0-DEV0',
      name: 'Alice',
      email: 'alice@x.example',
      password: 'correct horse battery',
      organization: 'Acme',
    });
  });

  it('shows a wrong code at the code field', async () => {
    renderApp('/setup', settingUp(() => refused(403, 'setup.code_invalid')).api);
    await screen.findByRole('heading', { level: 1, name: 'Set up Open Scheduler' });
    fill();
    const code = screen.getByLabelText('Setup code');
    await waitFor(() => expect(code.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(code.getAttribute('aria-describedby')?.split(' ').at(-1) ?? '')?.textContent).toBe(
      'The setup code is wrong.',
    );
  });

  it("shows a field's problem under that field", async () => {
    const invalid = problem(422, 'validation_failed', {
      errors: [{ code: 'password.too_short', path: ['body', 'password'], params: {} }],
    });
    renderApp('/setup', settingUp(() => json(invalid, 422)).api);
    await screen.findByRole('heading', { level: 1, name: 'Set up Open Scheduler' });
    fill();
    const password = screen.getByLabelText('Password');
    await waitFor(() => expect(password.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('A password has at least 10 characters.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says of an empty field that it is to be filled in, by no name of the request', async () => {
    const empty = { reason: 'string_too_short', min_length: 1 };
    const invalid = problem(422, 'validation_failed', {
      errors: ['code', 'email'].map((name) => ({ code: 'value.invalid', path: ['body', name], params: empty })),
    });
    renderApp('/setup', settingUp(() => json(invalid, 422)).api);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    expect(await screen.findAllByText('Fill this in.')).toHaveLength(2);
    expect(screen.queryByText(/The value of/)).toBeNull();
  });

  it('says the installation is set up when it is', async () => {
    renderApp('/setup', apiFor(null));
    expect(await screen.findByText('Open Scheduler is set up already. Please sign in.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in');
  });
});
