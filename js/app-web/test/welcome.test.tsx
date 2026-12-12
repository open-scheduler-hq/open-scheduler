import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, problem } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

const nobody = { organizations: [], current_organization: null };

describe('the welcome page', () => {
  it('asks for an invitation when the person may not create an organization', async () => {
    renderApp('/welcome', apiFor(sessionOut(nobody)));
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome, Alice' })).toBeTruthy();
    expect(screen.getByText(/ask someone in it to invite you/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Name of the organization' })).toBeNull();
  });

  it('creates an organization and opens it', async () => {
    let created = false;
    const api = apiFor(null, undefined, {
      'GET /api/app/v1/session': () =>
        json(
          created
            ? sessionOut({ organizations: [{ id: 'o-new', name: 'Acme' }], current_organization: 'o-new' })
            : sessionOut({ ...nobody, may_create_organization: true }),
        ),
      'POST /api/app/v1/organizations': () => {
        created = true;
        return json({ id: 'o-new', name: 'Acme' }, 201);
      },
    });
    const app = renderApp('/welcome', api);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name of the organization' }), 'Acme');
    await userEvent.click(screen.getByRole('button', { name: 'Create the organization' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-new'));
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({ name: 'Acme' });
  });

  it('shows a refused name at the field and moves the focus there', async () => {
    const api = apiFor(sessionOut({ ...nobody, may_create_organization: true }), undefined, {
      'POST /api/app/v1/organizations': () =>
        json(
          problem(422, 'validation_failed', {
            errors: [{ code: 'name.invalid', path: ['body', 'name'], params: {} }],
          }),
          422,
        ),
    });
    renderApp('/welcome', api);
    const name = await screen.findByRole('textbox', { name: 'Name of the organization' });
    fireEvent.change(name, { target: { value: 'x'.repeat(101) } });
    fireEvent.click(screen.getByRole('button', { name: 'Create the organization' }));
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    const error = document.getElementById(name.getAttribute('aria-describedby') ?? '');
    expect(error?.textContent).toBe('A name has 1 to 100 characters.');
    await waitFor(() => expect(document.activeElement).toBe(name));
  });
});
