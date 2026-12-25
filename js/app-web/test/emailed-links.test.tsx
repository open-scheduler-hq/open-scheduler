import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { captureFragmentCode, takeCapturedCode } from '../src/routing/fragment';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

const CODE = 'abc-CODE-123';
const ENDED = 'This link was used or has ended.';

/** As `main.tsx` does: the emailed link's fragment is taken before the app renders. */
function opened(path: string) {
  window.history.replaceState(null, '', `${path}#code=${CODE}`);
  captureFragmentCode();
  window.history.replaceState(null, '', '/');
}

/** No request's URL holds the code; the ones to `paths` hold it in their bodies. */
function expectCodeOnlyInBodies(requests: FakeRequest[], paths: string[]) {
  for (const request of requests) {
    expect(`${request.path}?${request.query}`).not.toContain(CODE);
  }
  const sent = requests.filter((request) => paths.includes(request.path));
  expect(sent.length).toBeGreaterThan(0);
  for (const request of sent) expect(JSON.stringify(request.body)).toContain(CODE);
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  takeCapturedCode(); // nothing left over from another test
});

describe('the forgotten-password page', () => {
  it.each([
    ['sent', () => json({ status: 'check_email' }, 202)],
    ['throttled', () => refused(429, 'throttle.wait', { params: { seconds: 30 } })],
  ])('shows the same page whatever the answer: %s', async (_, answer) => {
    const api = apiFor(null, undefined, { 'POST /api/app/v1/auth/forgot-password': answer });
    renderApp('/forgot-password', api);
    await screen.findByLabelText('Email address');
    type('Email address', 'grace@x.example');
    fireEvent.click(screen.getByRole('button', { name: 'Send the link' }));
    expect(await screen.findByText(/If an account has this address, an email with a link is on its way/)).toBeTruthy();
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({ email: 'grace@x.example' });
  });

  it.each([
    ['unavailable', () => refused(503, 'smtp.off')],
    ['a server error', () => json({ detail: 'Internal Server Error' }, 500)],
    [
      'the network down',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('says to try again, promising no email, when the request failed: %s', async (_, answer) => {
    renderApp('/forgot-password', apiFor(null, undefined, { 'POST /api/app/v1/auth/forgot-password': answer }));
    await screen.findByLabelText('Email address');
    type('Email address', 'grace@x.example');
    fireEvent.click(screen.getByRole('button', { name: 'Send the link' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Try again');
    expect(screen.queryByText(/an email with a link is on its way/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Send the link' })).toBeTruthy();
  });

  it('says to ask an administrator when the installation sends no email', async () => {
    renderApp('/forgot-password', apiFor(null, statusOut({ smtp: false })));
    expect(await screen.findByText(/This installation sends no email/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send the link' })).toBeNull();
  });
});

describe('the reset page', () => {
  it('sets the password, with the second factor when the account has one, and signs in', async () => {
    opened('/reset-password');
    let signedIn = false;
    let calls = 0;
    const api = apiFor(null, undefined, {
      'GET /api/app/v1/session': () => (signedIn ? json(sessionOut()) : refused(401, 'auth.required')),
      'POST /api/app/v1/auth/reset-password': () => {
        calls += 1;
        if (calls === 1) return refused(403, 'second_factor.required');
        signedIn = true;
        return json({ status: 'signed_in', csrf_token: 'token-5' });
      },
    });
    const app = renderApp('/reset-password', api);
    await screen.findByLabelText('New password');
    type('New password', 'a brand new password');
    fireEvent.click(screen.getByRole('button', { name: 'Set the password' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '112233' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set the password' }));
    await waitFor(() => expect(app.location()).toBe('/o/a'));
    const sent = api.requests.filter((r) => r.path === '/api/app/v1/auth/reset-password').map((r) => r.body);
    expect(sent).toEqual([
      { code: CODE, password: 'a brand new password' },
      { code: CODE, password: 'a brand new password', totp_code: '112233' },
    ]);
    expectCodeOnlyInBodies(api.requests, ['/api/app/v1/auth/reset-password']);
  });

  it('makes no request without a code, and says the link was used or ended', async () => {
    const api = apiFor(null);
    renderApp('/reset-password', api);
    expect(await screen.findByText(ENDED)).toBeTruthy();
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(api.requests.map((request) => request.path)).not.toContain('/api/app/v1/auth/reset-password');
  });
});

describe('the verification page', () => {
  it('sends the code once, even under StrictMode, and says the address is confirmed', async () => {
    opened('/verify-email');
    const api = apiFor(sessionOut(), undefined, {
      'POST /api/app/v1/auth/verify-email': () => json({ status: 'verified' }),
    });
    renderApp('/verify-email', api, { strict: true });
    expect(await screen.findByText('Your email address is confirmed.')).toBeTruthy();
    expect(api.requests.filter((request) => request.path === '/api/app/v1/auth/verify-email')).toHaveLength(1);
    expectCodeOnlyInBodies(api.requests, ['/api/app/v1/auth/verify-email']);
  });

  /** A verification that needs the account's session: refused until the fake signed in. */
  function verifying(more: Record<string, () => Response> = {}, status = statusOut()) {
    let signedIn = false;
    const api = apiFor(null, status, {
      'GET /api/app/v1/session': () => (signedIn ? json(sessionOut()) : refused(401, 'auth.required')),
      'POST /api/app/v1/auth/login': () => {
        signedIn = true;
        return json({ status: 'signed_in', csrf_token: 'token-9' });
      },
      'POST /api/app/v1/auth/verify-email': () =>
        signedIn ? json({ status: 'verified' }) : refused(403, 'verification.sign_in_required'),
      ...more,
    });
    return { api, signIn: () => (signedIn = true) };
  }

  it('signs in to the account in place, keeping the code, and confirms the address: one click', async () => {
    opened('/verify-email');
    const { api } = verifying();
    const app = renderApp('/verify-email', api);
    expect(await screen.findByText('Sign in to this account to confirm its address.')).toBeTruthy();
    // The address's owner who didn't make the account takes it with a reset.
    expect(screen.getByText(/Didn't make this account\?/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Forgot your password?' }).getAttribute('href')).toBe('/forgot-password');
    type('Email address', 'alice@x.example');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Your email address is confirmed.')).toBeTruthy();
    expect(app.location()).toBe('/verify-email');
    expect(api.requests.filter((request) => request.path === '/api/app/v1/auth/verify-email')).toHaveLength(2);
    expectCodeOnlyInBodies(api.requests, ['/api/app/v1/auth/verify-email']);
  });

  it('asks for the second factor in place, then confirms the address', async () => {
    opened('/verify-email');
    const { api, signIn } = verifying({
      'POST /api/app/v1/auth/login': () => json({ status: 'second_factor' }),
      'POST /api/app/v1/auth/login/second-factor': () => {
        signIn();
        return json({ status: 'signed_in', csrf_token: 'token-10' });
      },
    });
    renderApp('/verify-email', api);
    await screen.findByLabelText('Email address');
    type('Email address', 'alice@x.example');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '445566' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Your email address is confirmed.')).toBeTruthy();
    expectCodeOnlyInBodies(api.requests, ['/api/app/v1/auth/verify-email']);
  });

  it('tells another account it is not theirs, and signs it out, staying here', async () => {
    opened('/verify-email');
    const api = apiFor(sessionOut(), undefined, {
      'POST /api/app/v1/auth/verify-email': () => refused(403, 'verification.sign_in_required'),
      'POST /api/app/v1/auth/logout': () => new Response(null, { status: 204 }),
    });
    const app = renderApp('/verify-email', api);
    expect(
      await screen.findByText('You’re signed in as alice@x.example, but this link is for another account.'),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(app.location()).toBe('/verify-email');
  });

  it("offers an account without a password its providers, as the code can't come along", async () => {
    opened('/verify-email');
    const { api } = verifying({}, statusOut({ providers: [{ slug: 'corp', name: 'Corp' }] }));
    renderApp('/verify-email', api);
    expect(await screen.findByText('No password? Sign in with your provider, then open the link again.')).toBeTruthy();
    const corp = screen.getByRole('link', { name: 'Sign in with Corp' }).getAttribute('href') ?? '';
    expect(corp).toBe('/api/app/v1/auth/oidc/corp/start?next=%2F');
    expect(corp).not.toContain(CODE);
  });

  it('says a used link was used, and makes no request after a reload', async () => {
    opened('/verify-email');
    const used = apiFor(sessionOut(), undefined, {
      'POST /api/app/v1/auth/verify-email': () => refused(400, 'code.invalid'),
    });
    const first = renderApp('/verify-email', used);
    expect(await screen.findByText(ENDED)).toBeTruthy();
    first.unmount();
    const reloaded = apiFor(sessionOut());
    renderApp('/verify-email', reloaded);
    expect(await screen.findByText(ENDED)).toBeTruthy();
    expect(reloaded.requests.map((request) => request.path)).not.toContain('/api/app/v1/auth/verify-email');
  });
});

describe('the invitation page', () => {
  const invitation = { organization_name: 'Acme', email: 'dave@x.example', invited_by: 'Alice' };

  it('signs a new person up with the invitation, the email fixed, and opens the organization', async () => {
    opened('/invitation');
    let signedUp = false;
    const api = apiFor(null, undefined, {
      'POST /api/app/v1/invitations/inspect': () => json(invitation),
      'GET /api/app/v1/session': () =>
        signedUp
          ? json(sessionOut({ user: { ...sessionOut().user, email: 'dave@x.example' }, current_organization: 'b' }))
          : refused(401, 'auth.required'),
      'POST /api/app/v1/auth/sign-up': () => {
        signedUp = true;
        return json({ status: 'signed_in', csrf_token: 'token-7' });
      },
    });
    const app = renderApp('/invitation', api);
    expect(await screen.findByText('Alice invites you to Acme.')).toBeTruthy();
    const email = screen.getByLabelText('Email address') as HTMLInputElement;
    expect(email.value).toBe('dave@x.example');
    expect(email.readOnly).toBe(true);
    type('Your name', 'Dave');
    type('Password', 'a long enough password');
    fireEvent.click(screen.getByRole('button', { name: 'Create the account and join' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'));
    expect(api.requests.find((request) => request.path === '/api/app/v1/auth/sign-up')?.body).toEqual({
      name: 'Dave',
      email: 'dave@x.example',
      password: 'a long enough password',
      invitation: CODE,
    });
    expectCodeOnlyInBodies(api.requests, ['/api/app/v1/invitations/inspect', '/api/app/v1/auth/sign-up']);
  });

  it('signs an existing person in, through the second factor, keeps the code, and accepts', async () => {
    opened('/invitation');
    let signedIn = false;
    let joined = false;
    const dave = { ...sessionOut().user, email: 'dave@x.example' };
    const api = apiFor(null, undefined, {
      'POST /api/app/v1/invitations/inspect': () => json(invitation),
      'GET /api/app/v1/session': () => {
        if (!signedIn) return refused(401, 'auth.required');
        return json(
          sessionOut({
            user: dave,
            organizations: joined ? [{ id: 'o-acme', name: 'Acme' }] : [],
            current_organization: joined ? 'o-acme' : null,
          }),
        );
      },
      'POST /api/app/v1/auth/login': () => json({ status: 'second_factor' }),
      'POST /api/app/v1/auth/login/second-factor': () => {
        signedIn = true;
        return json({ status: 'signed_in', csrf_token: 'token-8' });
      },
      'POST /api/app/v1/invitations/accept': () => {
        joined = true;
        return json({ organization_id: 'o-acme' });
      },
    });
    const app = renderApp('/invitation', api);
    fireEvent.click(await screen.findByRole('button', { name: 'I have an account: sign in' }));
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('dave@x.example');
    type('Password', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '445566' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-acme'));
    expect(api.requests.find((request) => request.path === '/api/app/v1/invitations/accept')?.body).toEqual({
      code: CODE,
    });
    expectCodeOnlyInBodies(api.requests, ['/api/app/v1/invitations/inspect', '/api/app/v1/invitations/accept']);
  });

  it('lets the invited person accept when signed in, and tells another person it is not theirs', async () => {
    opened('/invitation');
    const other = apiFor(sessionOut(), undefined, {
      'POST /api/app/v1/invitations/inspect': () => json(invitation),
      'POST /api/app/v1/auth/logout': () => new Response(null, { status: 204 }),
    });
    const first = renderApp('/invitation', other);
    expect(
      await screen.findByText('You’re signed in as alice@x.example, but this invitation is for dave@x.example.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept the invitation' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Create the account and join' })).toBeTruthy();
    await waitFor(() => expect(first.location()).toBe('/invitation'));
    first.unmount();

    opened('/invitation');
    const dave = sessionOut({ user: { ...sessionOut().user, email: 'Dave@X.example' } });
    const mine = apiFor(dave, undefined, {
      'POST /api/app/v1/invitations/inspect': () => json(invitation),
      'POST /api/app/v1/invitations/accept': () => json({ organization_id: 'b' }),
    });
    const second = renderApp('/invitation', mine);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept the invitation' }));
    await waitFor(() => expect(second.location()).toBe('/o/b'));
  });

  it('says when signing another person out failed, and keeps them signed in', async () => {
    opened('/invitation');
    const api = apiFor(sessionOut(), undefined, {
      'POST /api/app/v1/invitations/inspect': () => json(invitation),
      'POST /api/app/v1/auth/logout': () => new Response(null, { status: 500 }),
    });
    renderApp('/invitation', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't sign out. Check your connection and try again.",
    );
    expect(screen.queryByRole('button', { name: 'Create the account and join' })).toBeNull();
    expect(
      screen.getByText('You’re signed in as alice@x.example, but this invitation is for dave@x.example.'),
    ).toBeTruthy();
  });

  it('says an invitation that ended has ended, and makes no request without a code', async () => {
    opened('/invitation');
    const ended = apiFor(null, undefined, {
      'POST /api/app/v1/invitations/inspect': () => refused(400, 'invitation.invalid'),
    });
    const first = renderApp('/invitation', ended);
    expect(await screen.findByText("This invitation isn't valid any more. Ask for a new one.")).toBeTruthy();
    // What to do is said once.
    expect(screen.getAllByText(/ask for a new one/i)).toHaveLength(1);
    first.unmount();
    const reloaded = apiFor(null);
    renderApp('/invitation', reloaded);
    expect(await screen.findByText(ENDED)).toBeTruthy();
    expect(reloaded.requests.map((request) => request.path)).toEqual(['/api/app/v1/status', '/api/app/v1/session']);
  });
});
