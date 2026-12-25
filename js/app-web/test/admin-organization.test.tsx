/** The organization's settings. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi, organizationOut, sent } from './admin';
import { choose, chosen, mouse } from './controls';
import { type FakeRequest, json, problem, refused } from './fake-api';
import { renderApp, sessionOut } from './render';

const PATH = '/api/app/v1/organization';

function api(options: { patch?: (request: FakeRequest) => Response; totp?: boolean; defaults?: string[] } = {}) {
  let name = 'Acme';
  let stored = organizationOut({ default_groups: options.defaults ?? ['g-crew'], token_max_days: 90, language: 'de' });
  return adminApi(
    {
      'GET /api/app/v1/organization': () => json(stored),
      'PATCH /api/app/v1/organization': (request) => {
        if (options.patch) return options.patch(request);
        stored = { ...stored, ...(request.body as object) };
        name = stored.name;
        return json(stored);
      },
      'GET /api/app/v1/session': () =>
        json(
          sessionOut({
            totp: options.totp ?? false,
            organizations: [
              { id: 'a', name },
              { id: 'b', name: 'Beta' },
            ],
          }),
        ),
    },
    { session: sessionOut({ totp: options.totp ?? false }) },
  );
}

async function form() {
  await screen.findByRole('heading', { name: 'Organization', level: 1 });
  return screen.findByRole('button', { name: 'Save' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the organization's settings", () => {
  it('show the stored values', async () => {
    renderApp('/o/a/admin/organization', api());
    await form();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Acme');
    expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('de');
    expect((screen.getByLabelText('Second factor') as HTMLSelectElement).value).toBe('off');
    expect((screen.getByLabelText('Days an invitation lasts') as HTMLInputElement).value).toBe('7');
    expect((screen.getByLabelText('Longest life of an API token, in days') as HTMLInputElement).value).toBe('90');
    const groups = screen.getByRole('group', { name: 'Default groups' });
    expect((within(groups).getByRole('checkbox', { name: 'Crew' }) as HTMLInputElement).checked).toBe(true);
  });

  it('send only what changed, and say when nothing did', async () => {
    const app = api();
    renderApp('/o/a/admin/organization', app);
    fireEvent.click(await form());
    expect(await screen.findByText('Nothing changed.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', PATH)).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Labs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(sent(app.requests, 'PATCH', PATH).map((request) => request.body)).toEqual([{ name: 'Acme Labs' }]);
  });

  it('are set with a mouse: the language and the second factor picked from their lists', async () => {
    mouse();
    const app = api();
    renderApp('/o/a/admin/organization', app);
    await form();
    const language = screen.getByLabelText('Language');
    expect(chosen(language)).toBe('Deutsch');
    await choose(language, 'English');
    await choose(screen.getByLabelText('Second factor'), 'Required for administrators');
    expect(screen.getByText(/^You'll be asked to set up a second factor/)).toBeTruthy(); // before it is saved
    fireEvent.change(screen.getByLabelText('Days an invitation lasts'), { target: { value: '14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(app.requests, 'PATCH', PATH).map((request) => request.body)).toEqual([
      { language: 'en', require_2fa: 'admins', invitation_days: 14 },
    ]);
  });

  it('reread what the organization offers after a save: the basics may have set People up', async () => {
    const app = api();
    let ready = false;
    app.route('GET /api/v1/plugins/products/directory', () => json({ ready, can: [] }));
    app.route('PATCH /api/app/v1/organization', (request) => {
      ready = true;
      return json({ ...organizationOut({ language: 'de' }), ...(request.body as object) });
    });
    renderApp('/o/a/admin/organization', app);
    await form();
    expect(screen.queryByRole('link', { name: 'People' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Labs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('link', { name: 'People' })).toBeTruthy();
  });

  it('send no limit for API tokens when the field is emptied', async () => {
    const app = api();
    renderApp('/o/a/admin/organization', app);
    await form();
    fireEvent.change(screen.getByLabelText('Longest life of an API token, in days'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(app.requests, 'PATCH', PATH).map((request) => request.body)).toEqual([{ token_max_days: null }]);
  });

  it("show a refused field's text at it, whichever way the server names it", async () => {
    let round = 0;
    renderApp(
      '/o/a/admin/organization',
      api({
        patch: () => {
          round += 1;
          return round === 1
            ? json(
                problem(422, 'validation_failed', {
                  errors: [{ code: 'value.invalid', path: ['invitation_days'], params: {} }],
                }),
                422,
              )
            : json(
                problem(422, 'validation_failed', {
                  errors: [{ code: 'group.not_found', path: ['body', 'default_groups', 0], params: {} }],
                }),
                422,
              );
        },
      }),
    );
    await form();
    fireEvent.change(screen.getByLabelText('Days an invitation lasts'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Days an invitation lasts').getAttribute('aria-invalid')).toBe('true'),
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Crew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const groups = screen.getByRole('group', { name: 'Default groups' });
    await waitFor(() => expect(groups.getAttribute('aria-invalid')).toBe('true'));
  });

  it("show a refusal to give what the admin doesn't hold, and keep the boxes as they were", async () => {
    renderApp('/o/a/admin/organization', api({ defaults: [], patch: () => refused(403, 'forbidden') }));
    await form();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Crew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const summary = await screen.findByRole('alert');
    expect(summary.textContent).toContain('You can only give or take away what you hold yourself.');
    expect((screen.getByRole('checkbox', { name: 'Crew' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('offer only groups set here as default groups, and send the others it keeps', async () => {
    const app = api({ defaults: ['g-crew', 'g-old'] });
    renderApp('/o/a/admin/organization', app);
    await form();
    const groups = screen.getByRole('group', { name: 'Default groups' });
    expect((within(groups).getByRole('checkbox', { name: /Corp/ }) as HTMLInputElement).disabled).toBe(true);
    expect((within(groups).getByRole('checkbox', { name: /Old/ }) as HTMLInputElement).disabled).toBe(true);
    expect(within(groups).getByText('From Test ID')).toBeTruthy();
    fireEvent.click(within(groups).getByRole('checkbox', { name: 'Crew' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    expect(sent(app.requests, 'PATCH', PATH).map((request) => request.body)).toEqual([{ default_groups: ['g-old'] }]);
  });

  it('warn an admin without a second factor that requiring one will ask them too', async () => {
    renderApp('/o/a/admin/organization', api({ totp: false }));
    await form();
    expect(screen.queryByText("You'll be asked to set up a second factor, unless your provider's counts.")).toBeNull();
    fireEvent.change(screen.getByLabelText('Second factor'), { target: { value: 'admins' } });
    expect(
      await screen.findByText("You'll be asked to set up a second factor, unless your provider's counts."),
    ).toBeTruthy();
  });

  it('name the organization anew in the header after a save', async () => {
    renderApp('/o/a/admin/organization', api());
    await form();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Labs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved.');
    const switcher = await screen.findByRole('button', { name: 'Organization: Acme Labs. Switch organization' });
    expect(switcher.textContent).toBe('Acme Labs');
  });
});
