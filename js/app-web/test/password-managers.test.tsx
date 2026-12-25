/**
 * What a password manager and a phone's keyboard go by: the `name`, `type` and `autocomplete` of every field one signs
 * in with, signs up with, sets a new password in or proves a second factor in. Written down from the pages as they were
 * before they were built with MUI: a field that changes here is no longer filled in for people who saved their
 * password.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureFragmentCode, takeCapturedCode } from '../src/routing/fragment';
import { me } from './account';
import { type Handler, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

/** The fields in `root`, each as "name type autocomplete", with what else a phone's keyboard goes by. */
function fields(root: ParentNode = screen.getByRole('main')): string[] {
  return [...root.querySelectorAll<HTMLInputElement>('form input:not([type="hidden"])')].map((input) =>
    [
      input.name,
      input.type,
      input.getAttribute('autocomplete') ?? '-',
      ...(input.inputMode ? [input.inputMode] : []),
      ...(input.maxLength > 0 && input.maxLength < 10 ? [`at most ${input.maxLength}`] : []),
      ...(input.readOnly ? ['fixed'] : []),
    ].join(' '),
  );
}

const CODE = 'code text one-time-code numeric at most 6';
const RECOVERY = 'recovery_code text off';
const SIGN_IN = ['email email username', 'password password current-password'];

/** As `main.tsx` does: the emailed link's fragment is taken before the app renders. */
function opened(path: string) {
  window.history.replaceState(null, '', `${path}#code=abc-CODE-123`);
  captureFragmentCode();
  window.history.replaceState(null, '', '/');
}

const signedOut = (routes: Record<string, Handler> = {}, status = statusOut()) => apiFor(null, status, routes);

const signedIn = (routes: Record<string, Handler> = {}, account: Record<string, unknown> = {}) =>
  apiFor(sessionOut(), undefined, {
    'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/me': () => json(me(account)),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    ...routes,
  });

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const heading = () => screen.findByRole('heading', { level: 1 });

beforeEach(() => {
  takeCapturedCode(); // nothing left over from another test
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the fields a password manager fills in, before signing in', () => {
  it('signing in', async () => {
    renderApp('/sign-in', signedOut());
    await heading();
    expect(fields()).toEqual(SIGN_IN);
  });

  it('its second factor, by a code or a recovery code', async () => {
    renderApp('/sign-in/second-factor', signedOut());
    await heading();
    expect(fields()).toEqual([CODE]);
    expect(screen.getByLabelText('Code').getAttribute('pattern')).toBe('[0-9]*');
    press('Use a recovery code instead');
    expect(fields()).toEqual([RECOVERY]);
    expect(screen.getByLabelText('Recovery code').getAttribute('spellcheck')).toBe('false');
  });

  it('linking a provider’s account', async () => {
    renderApp(
      '/sign-in/link',
      signedOut({ 'POST /api/app/v1/auth/oidc/link': () => refused(403, 'second_factor.required') }),
    );
    await heading();
    expect(fields()).toEqual(['password password current-password']);
    press('Confirm and sign in');
    await screen.findByLabelText('Code');
    expect(fields()).toEqual(['password password current-password', CODE]);
  });

  it('signing up', async () => {
    renderApp('/sign-up', signedOut({}, statusOut({ sign_up: true })));
    await heading();
    expect(fields()).toEqual(['name text name', 'email email email', 'password password new-password']);
  });

  it('setting the installation up', async () => {
    renderApp('/setup', signedOut({}, statusOut({ setup_required: true })));
    await heading();
    expect(fields()).toEqual([
      'code text off',
      'name text name',
      'email email email',
      'password password new-password',
      'organization text organization',
    ]);
  });

  it('a forgotten password', async () => {
    renderApp('/forgot-password', signedOut());
    await heading();
    expect(fields()).toEqual(['email email email']);
  });

  it('a new password, with the second factor', async () => {
    opened('/reset-password');
    renderApp(
      '/reset-password',
      signedOut({ 'POST /api/app/v1/auth/reset-password': () => refused(403, 'second_factor.required') }),
    );
    await screen.findByLabelText('New password');
    expect(fields()).toEqual(['password password new-password']);
    press('Set the password');
    await screen.findByLabelText('Code');
    expect(fields()).toEqual(['password password new-password', CODE]);
  });

  it('an invitation: signing up, signing in, the second factor', async () => {
    opened('/invitation');
    renderApp(
      '/invitation',
      signedOut({
        'POST /api/app/v1/invitations/inspect': () =>
          json({
            organization_id: 'a',
            organization_name: 'Acme',
            email: 'dave@x.example',
            invited_by: 'Alice',
            ends_at: '2027-01-01T00:00:00Z',
          }),
        'POST /api/app/v1/auth/login': () => json({ status: 'second_factor' }),
      }),
    );
    await screen.findByLabelText('Your name');
    expect(fields()).toEqual(['email email - fixed', 'name text name', 'password password new-password']);
    press('I have an account: sign in');
    expect(fields()).toEqual(SIGN_IN);
    press('Sign in');
    await screen.findByLabelText('Code');
    expect(fields()).toEqual([CODE]);
  });

  it('confirming an address: signing in, the second factor', async () => {
    opened('/verify-email');
    renderApp(
      '/verify-email',
      signedOut({
        'POST /api/app/v1/auth/verify-email': () => refused(401, 'verification.sign_in_required'),
        'POST /api/app/v1/auth/login': () => json({ status: 'second_factor' }),
      }),
    );
    await screen.findByLabelText('Email address');
    expect(fields()).toEqual(SIGN_IN);
    press('Sign in');
    await screen.findByLabelText('Code');
    expect(fields()).toEqual([CODE]);
  });
});

describe('the fields a password manager fills in, in the account’s settings', () => {
  it('the profile', async () => {
    renderApp('/settings/profile', signedIn());
    await screen.findByLabelText('Name');
    expect(fields()).toEqual(['display_name text name', 'email email email']);
  });

  it('the password', async () => {
    renderApp('/settings/password', signedIn());
    await screen.findByLabelText('Current password');
    expect(fields()).toEqual(['current password current-password', 'new password new-password']);
  });

  it('turning the second factor on', async () => {
    renderApp(
      '/settings/second-factor',
      signedIn({
        'POST /api/app/v1/me/totp': () => json({ secret: 'JBSWY3DP', uri: 'otpauth://totp/x', qr_svg: '<svg/>' }),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    await screen.findByLabelText('Code');
    expect(fields()).toEqual(['code text one-time-code numeric at most 7']); // a code may be typed in two halves
  });

  it.each([
    ['with a password', { has_password: true }, ['password password current-password', CODE]],
    ['through a provider', { has_password: false }, [CODE]],
  ])('confirming it’s you, %s', async (_, account, wanted) => {
    renderApp(
      '/settings/second-factor',
      signedIn(
        { 'POST /api/app/v1/me/recovery-codes': () => refused(403, 'reauth.required') },
        { totp: true, ...account },
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'New recovery codes' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(fields(dialog)).toEqual(wanted));
  });
});
