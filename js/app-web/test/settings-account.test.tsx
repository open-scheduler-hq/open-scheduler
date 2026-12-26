import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { me } from './account';
import { choose, chosen, mouse } from './controls';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

function api(routes: Parameters<typeof apiFor>[2] = {}, account: Record<string, unknown> = {}) {
  return apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/me': () => json(me(account)),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    ...routes,
  });
}

/** Answers `reauth.required` once, then `answer`. */
function onceRefused(answer: () => Response, seen: FakeRequest[]) {
  let refusedYet = false;
  return (request: FakeRequest) => {
    seen.push(request);
    if (!refusedYet) {
      refusedYet = true;
      return refused(403, 'reauth.required');
    }
    return answer();
  };
}

async function confirmPassword() {
  const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
  fireEvent.change(await within(dialog).findByLabelText('Password'), { target: { value: 'correct horse' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the settings', () => {
  it("shows a provider's refusal and takes it out of the address", async () => {
    const app = renderApp('/settings/profile?oidc_error=oidc.expired&provider_error=access_denied', api());
    expect(await screen.findByText(/The sign-in took too long/)).toBeTruthy();
    expect(screen.getByText(/access_denied/)).toBeTruthy();
    await waitFor(() => expect(app.location()).toBe('/settings/profile'));
  });

  it('lists the sections', async () => {
    renderApp('/settings/profile', api());
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect(within(nav).getByRole('link', { name: 'Profile' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Password' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Second factor' })).toBeTruthy();
  });
});

describe('the profile', () => {
  it('sends only what changed', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/profile',
      api({
        'PATCH /api/app/v1/me': (request) => {
          seen.push(request);
          return json(me({ display_name: 'Alicia' }));
        },
      }),
    );
    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Alicia' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toEqual({ display_name: 'Alicia' });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('takes a language and a time zone from their lists with a mouse, and sends only what changed', async () => {
    mouse();
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/profile',
      api({
        'PATCH /api/app/v1/me': (request) => {
          seen.push(request);
          return json(me({ locale: 'de', time_zone: 'Europe/Vienna' }));
        },
      }),
    );
    expect(chosen(await screen.findByLabelText('Language'))).toBe('English');
    await choose(screen.getByLabelText('Language'), 'Deutsch');
    expect(chosen(screen.getByLabelText('Time zone'))).toBe('The browser’s');
    await choose(screen.getByLabelText('Time zone'), 'Europe/Vienna');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toEqual({ locale: 'de', time_zone: 'Europe/Vienna' });
  });

  it('says that a new language is saved in that language', async () => {
    let locale = 'en';
    renderApp('/settings/profile', {
      ...api({
        'GET /api/app/v1/session': () => json(sessionOut({ user: { ...sessionOut().user, locale } })),
        'GET /api/app/v1/me': () => json(me({ locale })),
        'PATCH /api/app/v1/me': () => {
          locale = 'de';
          return json(me({ locale }));
        },
      }),
    });
    fireEvent.change(await screen.findByLabelText('Language'), { target: { value: 'de' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Gespeichert.')).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it("keeps a stored language and time zone it doesn't list, and offers them", async () => {
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Europe/Berlin']);
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/profile',
      api(
        {
          'PATCH /api/app/v1/me': (request) => {
            seen.push(request);
            return json(me({ display_name: 'Alicia', locale: 'fr', time_zone: 'UTC' }));
          },
        },
        { locale: 'fr', time_zone: 'UTC' },
      ),
    );
    const name = await screen.findByLabelText('Name');
    expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('fr');
    expect((screen.getByLabelText('Time zone') as HTMLSelectElement).value).toBe('UTC');
    fireEvent.change(name, { target: { value: 'Alicia' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]?.body).toEqual({ display_name: 'Alicia' });
  });

  it('changes the email through a confirmation', async () => {
    const seen: FakeRequest[] = [];
    renderApp('/settings/profile', api({ 'PATCH /api/app/v1/me': onceRefused(() => json(me()), seen) }));
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'alice@y.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await confirmPassword();
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]?.body).toEqual({ email: 'alice@y.example' });
    expect(await screen.findByText(/A link went to alice@y\.example/)).toBeTruthy();
  });

  it('sends the verification email again while the address is unverified', async () => {
    let sent = false;
    renderApp(
      '/settings/profile',
      api(
        {
          'POST /api/app/v1/me/verify-email': () => {
            sent = true;
            return json({ status: 'sent' }, 202);
          },
        },
        { email_verified: false },
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send the verification email again' }));
    await waitFor(() => expect(sent).toBe(true));
  });
});

describe('the password', () => {
  it('changes through a confirmation', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/password',
      api({ 'POST /api/app/v1/me/password': onceRefused(() => new Response(null, { status: 204 }), seen) }),
    );
    fireEvent.change(await screen.findByLabelText('Current password'), { target: { value: 'old password!' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a new password!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await confirmPassword();
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]?.body).toEqual({ current: 'old password!', new: 'a new password!' });
    expect(await screen.findByText('Your password was changed.')).toBeTruthy();
  });

  it('says what a change leaves working', async () => {
    renderApp('/settings/password', api({}));
    expect(await screen.findByText(/API tokens and calendar feed addresses keep working/)).toBeTruthy();
  });

  it('tells an account without a password how to get one', async () => {
    renderApp('/settings/password', api({}, { has_password: false }));
    expect(await screen.findByText(/has no password/)).toBeTruthy();
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });
});

describe('the second factor', () => {
  it('is set up: the QR code, the code, then the recovery codes once', async () => {
    let code: unknown = null;
    renderApp(
      '/settings/second-factor',
      api({
        'POST /api/app/v1/me/totp': () =>
          json({
            secret: 'JBSWY3DPEHPK3PXP',
            uri: 'otpauth://totp/x',
            qr_svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
          }),
        'POST /api/app/v1/me/totp/confirm': (request) => {
          code = request.body;
          return json({ recovery_codes: ['aaaa-bbbb', 'cccc-dddd'] });
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    const image = (await screen.findByRole('img', { name: /QR code/ })) as HTMLImageElement;
    expect(image.src.startsWith('data:image/svg+xml,')).toBe(true);
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Code/), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('aaaa-bbbb')).toBeTruthy();
    expect(code).toEqual({ code: '123456' });
    fireEvent.click(screen.getByRole('button', { name: 'I’ve saved them' }));
    await waitFor(() => expect(screen.queryByText('aaaa-bbbb')).toBeNull());
  });

  it('moves the focus to the recovery codes, a list with a name, and keeps them on the page alone', async () => {
    const codes = ['aaaa-bbbb', 'cccc-dddd'];
    const said = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn')];
    const fake = api({ 'POST /api/app/v1/me/recovery-codes': () => json({ recovery_codes: codes }) }, { totp: true });
    const app = renderApp('/settings/second-factor', fake);
    fireEvent.click(await screen.findByRole('button', { name: 'New recovery codes' }));
    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    await waitFor(() => expect(document.activeElement).toBe(list)); // read out, with how many there are
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list.textContent).toBe(codes.join('')); // text, not a field's value or a picture: it prints and copies
    const kept = [
      app.location(),
      document.location.href,
      JSON.stringify(window.history.state ?? null),
      JSON.stringify({ ...window.localStorage }),
      JSON.stringify({ ...window.sessionStorage }),
      JSON.stringify(said.flatMap((spy) => spy.mock.calls)),
      ...fake.requests.map((request) => `${request.path}?${request.query} ${JSON.stringify(request.body ?? null)}`),
    ].join('\n');
    for (const code of codes) expect(kept).not.toContain(code);
  });

  it("selects the recovery codes and says so where there's no clipboard (plain http)", async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    renderApp(
      '/settings/second-factor',
      api(
        { 'POST /api/app/v1/me/recovery-codes': () => json({ recovery_codes: ['aaaa-bbbb', 'cccc-dddd'] }) },
        {
          totp: true,
        },
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'New recovery codes' }));
    await screen.findByText('aaaa-bbbb');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText(/Couldn't copy/)).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Recovery codes' });
    await waitFor(() => expect(document.activeElement).toBe(list));
    const selected = window.getSelection()?.toString() ?? '';
    expect(selected).toContain('aaaa-bbbb');
    expect(selected).toContain('cccc-dddd');
  });

  it('turns off through a confirmation', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/settings/second-factor',
      api(
        { 'DELETE /api/app/v1/me/totp': onceRefused(() => new Response(null, { status: 204 }), seen) },
        { totp: true },
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn it off' }));
    await confirmPassword();
    await waitFor(() => expect(seen).toHaveLength(2));
  });

  it('shows a refusal to turn it off', async () => {
    renderApp(
      '/settings/second-factor',
      api({ 'DELETE /api/app/v1/me/totp': () => refused(409, 'totp.disabled') }, { totp: true }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, turn it off' }));
    expect((await screen.findByRole('alert')).textContent).toContain('No second factor is set up.');
  });
});
