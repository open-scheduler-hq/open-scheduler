import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

/** A person who signs in: signed out until `POST /auth/login` (or another route) answers signed in. */
function signingIn(routes: Parameters<typeof apiFor>[2] = {}, status = statusOut()) {
  const state = { signedIn: false };
  const signIn = () => {
    state.signedIn = true;
    return json({ status: 'signed_in', csrf_token: 'token-9' });
  };
  const api = apiFor(null, status, {
    'GET /api/app/v1/session': () =>
      state.signedIn ? json(sessionOut({ csrf_token: 'token-9' })) : refused(401, 'auth.required'),
    'POST /api/app/v1/auth/login': signIn,
    ...routes,
  });
  return { api, state, signIn };
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function signInAs(email = 'alice@x.example', password = 'correct horse battery') {
  type('Email address', email);
  type('Password', password);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('the sign-in page', () => {
  it('sends the email and password, then opens the page to come back to', async () => {
    const { api } = signingIn();
    const app = renderApp('/sign-in?next=%2Fo%2Fa%2Fapprovals', api);
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    await signInAs();
    await waitFor(() => expect(app.location()).toBe('/o/a/approvals'));
    const login = api.requests.find((request) => request.path === '/api/app/v1/auth/login');
    expect(login?.body).toEqual({ email: 'alice@x.example', password: 'correct horse battery' });
    const reread = api.requests.filter((request) => request.path === '/api/app/v1/session').at(-1);
    expect(reread?.headers.get('x-csrf-token')).toBe('token-9');
  });

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)', '/\t/evil.example'])(
    'never leaves the app for a forged next: %j',
    async (next) => {
      const { api } = signingIn();
      const app = renderApp(`/sign-in?${new URLSearchParams({ next })}`, api);
      await screen.findByRole('heading', { level: 1, name: 'Sign in' });
      await signInAs();
      await waitFor(() => expect(app.location()).toBe('/o/a')); // through `/`, to the current organization
    },
  );

  it('shows a wrong password once, as a summary, and keeps the email', async () => {
    const { api } = signingIn({ 'POST /api/app/v1/auth/login': () => refused(401, 'auth.invalid') });
    const app = renderApp('/sign-in', api);
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    await signInAs();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('The email address or password is wrong.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('alice@x.example');
    await waitFor(() => expect(app.location()).toBe('/sign-in'));
  });

  it('says how long to wait after too many tries', async () => {
    const { api } = signingIn({
      'POST /api/app/v1/auth/login': () => refused(429, 'throttle.wait', { params: { seconds: 30 } }),
    });
    renderApp('/sign-in', api);
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    await signInAs();
    expect((await screen.findByRole('alert')).textContent).toBe('Too many tries. Wait 30 seconds, then try again.');
  });

  it('asks for the second factor on its own page, keeping where to come back to', async () => {
    const { api } = signingIn({ 'POST /api/app/v1/auth/login': () => json({ status: 'second_factor' }) });
    const app = renderApp('/sign-in?next=%2Fo%2Fx', api);
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    await signInAs();
    await waitFor(() => expect(app.location()).toBe('/sign-in/second-factor?next=%2Fo%2Fx'));
  });

  it("links each identity provider's sign-in, and shows why one failed", async () => {
    const { api } = signingIn({}, statusOut({ providers: [{ slug: 'test-id', name: 'Test ID' }] }));
    renderApp('/sign-in?next=%2Fo%2Fx&oidc_error=oidc.provider_error&provider_error=access_denied', api);
    const link = await screen.findByRole('link', { name: 'Sign in with Test ID' });
    expect(link.getAttribute('href')).toBe('/api/app/v1/auth/oidc/test-id/start?next=%2Fo%2Fx');
    expect(screen.getByText('Your identity provider refused the sign-in.')).toBeTruthy();
    expect(screen.getByText(/access_denied/)).toBeTruthy();
  });

  it('shows no text for a code that is not one of the sign-in problems', async () => {
    const { api } = signingIn();
    renderApp('/sign-in?oidc_error=%3Cb%3Ehi%3C%2Fb%3E', api);
    expect(
      await screen.findByText('Signing in with your identity provider failed. Try again, or ask an administrator.'),
    ).toBeTruthy();
  });

  it('offers to sign up only when the installation allows it, and always the forgotten password', async () => {
    const closed = renderApp('/sign-in', signingIn().api);
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(screen.queryByRole('link', { name: 'Create an account' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Forgot your password?' }).getAttribute('href')).toBe('/forgot-password');
    closed.unmount();
    renderApp('/sign-in', signingIn({}, statusOut({ sign_up: true })).api);
    expect((await screen.findByRole('link', { name: 'Create an account' })).getAttribute('href')).toBe('/sign-up');
  });
});

describe('the second-factor page', () => {
  it('sends the code, then opens the page to come back to', async () => {
    const { api, signIn } = signingIn({
      'POST /api/app/v1/auth/login/second-factor': () => signIn(),
    });
    const app = renderApp('/sign-in/second-factor?next=%2Fo%2Fb', api);
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'));
    const sent = api.requests.find((request) => request.path === '/api/app/v1/auth/login/second-factor');
    expect(sent?.body).toEqual({ code: '123456' });
  });

  it('takes a recovery code instead', async () => {
    const { api, signIn } = signingIn({ 'POST /api/app/v1/auth/login/second-factor': () => signIn() });
    renderApp('/sign-in/second-factor', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Use a recovery code instead' }));
    fireEvent.change(screen.getByLabelText('Recovery code'), { target: { value: 'abcd-efgh-ijkl' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() =>
      expect(api.requests.find((r) => r.path === '/api/app/v1/auth/login/second-factor')?.body).toEqual({
        recovery_code: 'abcd-efgh-ijkl',
      }),
    );
  });

  it('shows a wrong code at the field, and a sign-in that waited too long with a way back', async () => {
    let calls = 0;
    const { api } = signingIn({
      'POST /api/app/v1/auth/login/second-factor': () =>
        ++calls === 1 ? refused(403, 'second_factor.invalid') : refused(401, 'second_factor.expired'),
    });
    const app = renderApp('/sign-in/second-factor?next=%2Fo%2Fb', api);
    const code = await screen.findByLabelText('Code');
    fireEvent.change(code, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(code.getAttribute('aria-invalid')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This sign-in waited too long. Please sign in again.');
    expect(screen.getByRole('link', { name: 'Sign in again' }).getAttribute('href')).toBe('/sign-in?next=%2Fo%2Fb');
    await waitFor(() => expect(app.location()).toBe('/sign-in/second-factor?next=%2Fo%2Fb'));
  });
});

describe('the link page', () => {
  it('asks for the password, then the second factor, and links', async () => {
    let calls = 0;
    const { api, signIn } = signingIn({
      'POST /api/app/v1/auth/oidc/link': () => {
        calls += 1;
        if (calls === 1) return refused(403, 'password.wrong');
        if (calls === 2) return refused(403, 'second_factor.required');
        return signIn();
      },
    });
    const app = renderApp('/sign-in/link?next=%2Fo%2Fb', api);
    const password = await screen.findByLabelText('Password of your account here');
    fireEvent.change(password, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
    await waitFor(() => expect(password.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(password.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Your current password is wrong.',
    );
    fireEvent.change(password, { target: { value: 'right' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
    const code = await screen.findByLabelText('Code');
    fireEvent.change(code, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'));
    const sent = api.requests.filter((request) => request.path === '/api/app/v1/auth/oidc/link').map((r) => r.body);
    expect(sent).toEqual([{ password: 'wrong' }, { password: 'right' }, { password: 'right', code: '654321' }]);
  });

  it('starts over at the sign-in page when the link ended', async () => {
    const { api } = signingIn({ 'POST /api/app/v1/auth/oidc/link': () => refused(401, 'oidc.expired') });
    const app = renderApp('/sign-in/link?next=%2Fo%2Fb', api);
    fireEvent.change(await screen.findByLabelText('Password of your account here'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
    await waitFor(() => expect(app.location()).toBe('/sign-in?oidc_error=oidc.expired&next=%2Fo%2Fb'));
    expect(
      await screen.findByText('The sign-in took too long or was started again. Please start it once more.'),
    ).toBeTruthy();
  });
});

describe('the sign-up page', () => {
  it('sends the name, email and password, and asks to check the inbox', async () => {
    const { api } = signingIn(
      { 'POST /api/app/v1/auth/sign-up': () => json({ status: 'check_email' }, 202) },
      statusOut({ sign_up: true }),
    );
    const app = renderApp('/sign-up', api);
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Carol' } });
    type('Email address', 'carol@x.example');
    type('Password', 'a long enough password');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account' }));
    await waitFor(() => expect(app.location()).toBe('/sign-up/check-email'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Check your inbox' })).toBeTruthy();
    expect(api.requests.find((request) => request.path === '/api/app/v1/auth/sign-up')?.body).toEqual({
      name: 'Carol',
      email: 'carol@x.example',
      password: 'a long enough password',
    });
  });

  it('says sign-up is closed when the installation doesn’t allow it', async () => {
    renderApp('/sign-up', signingIn().api);
    expect(await screen.findByText('Registration is closed here. Ask for an invitation.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create the account' })).toBeNull();
  });
});
