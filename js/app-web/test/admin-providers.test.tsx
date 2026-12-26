/** The instance's sign-in providers. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OidcProviderOut } from '../src/api/types';
import { me } from './account';
import { cancelConfirmation, confirmPassword, onceRefused, sent } from './admin';
import { choose, mouse } from './controls';
import { type FakeRequest, type Handler, json, problem, refused } from './fake-api';
import { apiFor, renderApp, sessionOut, statusOut } from './render';

function providerOut(
  overrides: Partial<OidcProviderOut> & { id: string; slug: string; name: string },
): OidcProviderOut {
  return {
    issuer: `https://${overrides.slug}.x.example`,
    client_id: `${overrides.slug}-client`,
    has_client_secret: true,
    scopes: ['openid', 'email', 'profile'],
    email_verified_claim: 'email_verified',
    allow_sign_up: false,
    link_by_email: false,
    checks_second_factor: false,
    enabled: true,
    organization_id: null,
    default_groups: [],
    groups_claim: null,
    sync_groups: false,
    email_domains: [],
    source: 'saved',
    shadowed: false,
    redirect_uri: `https://scheduler.x.example/api/app/v1/oidc/${overrides.slug}/callback`,
    ...overrides,
  };
}

const TEST_ID = providerOut({
  id: 'p-test',
  slug: 'test-id',
  name: 'Test ID',
  organization_id: 'o-acme',
  default_groups: ['g-crew', 'g-desk'],
});
const CORP = providerOut({ id: 'p-corp', slug: 'corp', name: 'Corp SSO', source: 'environment' });
const OLD = providerOut({ id: 'p-old', slug: 'old', name: 'Old SSO', shadowed: true, enabled: false });

function api(routes: Record<string, Handler> = {}) {
  return apiFor(sessionOut({ instance_admin: true }), statusOut(), {
    'GET /api/v1/me': () => json({ user: { id: 'u-alice', display_name: 'Alice', groups: [] }, tenant_admin: false }),
    'GET /api/app/v1/me': () => json(me({ id: 'u-alice', email: 'alice@x.example', totp: false })),
    'GET /api/app/v1/me/identities': () => json({ items: [] }),
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    'GET /api/app/v1/instance/oidc-providers': () => json({ items: [TEST_ID, CORP, OLD] }),
    'GET /api/app/v1/instance/organizations': (request) =>
      request.query.get('cursor') === 'c2'
        ? json({
            items: [
              { id: 'o-beta', name: 'Beta', members: 1, auto_join_domains: [], created_at: '2026-01-01T00:00:00Z' },
            ],
            next_cursor: null,
          })
        : json({
            items: [
              { id: 'o-acme', name: 'Acme', members: 3, auto_join_domains: [], created_at: '2026-01-01T00:00:00Z' },
            ],
            next_cursor: 'c2',
          }),
    ...routes,
  });
}

/** `hidden`: also while a dialog is over it. */
async function card(name: string, hidden = false): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { name, level: 2, hidden });
  const element = heading.closest('article');
  if (!element) throw new Error(`no card for ${name}`);
  return element;
}

async function openForm(button: HTMLElement) {
  fireEvent.click(button);
  return screen.findByRole('dialog', { name: /provider/i });
}

function check(form: HTMLElement, name: string | RegExp, value: boolean) {
  const box = within(form).getByRole('checkbox', { name }) as HTMLInputElement;
  if (box.checked !== value) fireEvent.click(box);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the instance's sign-in providers", () => {
  it('show each provider with its redirect URI to copy, and where it comes from', async () => {
    renderApp('/admin/sign-in', api());
    const test = await card('Test ID');
    expect(within(test).getByText('test-id')).toBeTruthy();
    expect(within(test).getByText('https://test-id.x.example')).toBeTruthy();
    expect((within(test).getByLabelText('Redirect URI') as HTMLInputElement).value).toBe(
      'https://scheduler.x.example/api/app/v1/oidc/test-id/callback',
    );
    expect(within(test).getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(within(test).getByText('Enabled')).toBeTruthy();
    expect(within(test).getByRole('button', { name: 'Edit' })).toBeTruthy();
    const corp = await card('Corp SSO');
    expect(within(corp).getByText('From the environment')).toBeTruthy();
    expect(within(corp).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(within(corp).queryByRole('button', { name: 'Delete' })).toBeNull();
    const old = await card('Old SSO');
    expect(within(old).getByText('Replaced by the environment')).toBeTruthy();
    expect(within(old).getByText('Disabled')).toBeTruthy();
  });

  it('add one with its fields, scopes from lines, no empty secret and no default groups', async () => {
    const made: OidcProviderOut[] = [];
    const created = (body: { slug: string; name: string }) => {
      made.push(providerOut({ id: 'p-new', ...body }));
      return made[0];
    };
    const app = api({
      'POST /api/app/v1/instance/oidc-providers': (request) =>
        json(created(request.body as { slug: string; name: string }), 201),
      'GET /api/app/v1/instance/oidc-providers': () => json({ items: [TEST_ID, CORP, OLD, ...made] }),
    });
    renderApp('/admin/sign-in', app);
    const first = await card('Test ID');
    const form = await openForm(await screen.findByRole('button', { name: 'Add a provider' }));
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Lab ID' } });
    fireEvent.change(within(form).getByLabelText('Slug'), { target: { value: 'lab-id' } });
    fireEvent.change(within(form).getByLabelText('Issuer'), { target: { value: 'https://lab.x.example' } });
    fireEvent.change(within(form).getByLabelText('Client ID'), { target: { value: 'lab' } });
    fireEvent.change(within(form).getByLabelText('Scopes'), { target: { value: 'openid\nemail\n\n groups ' } });
    fireEvent.change(within(form).getByLabelText('Organization'), { target: { value: 'o-beta' } });
    fireEvent.change(within(form).getByLabelText('Email domains'), { target: { value: ' beta.example\n\n' } });
    check(form, /^Let new people sign up/, true);
    fireEvent.click(within(form).getByRole('button', { name: 'Add provider' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'POST', '/api/app/v1/instance/oidc-providers').map((r) => r.body)).toEqual([
      {
        name: 'Lab ID',
        slug: 'lab-id',
        issuer: 'https://lab.x.example',
        client_id: 'lab',
        scopes: ['openid', 'email', 'groups'],
        email_verified_claim: 'email_verified',
        allow_sign_up: true,
        link_by_email: false,
        checks_second_factor: false,
        enabled: true,
        organization_id: 'o-beta',
        groups_claim: null,
        sync_groups: false,
        email_domains: ['beta.example'],
      },
    ]);
    // The page stayed as it was under the dialog; the focus goes to what the provider needs next, its redirect URI.
    expect(screen.getByText('Lab ID was added.')).toBeTruthy();
    const lab = await card('Lab ID');
    await waitFor(() => expect(document.activeElement).toBe(within(lab).getByLabelText('Redirect URI')));
    expect(first.isConnected).toBe(true);
  });

  it('stop syncing groups without a groups claim and an organization, sending nothing', async () => {
    const app = api();
    renderApp('/admin/sign-in', app);
    const form = await openForm(await screen.findByRole('button', { name: 'Add a provider' }));
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Lab ID' } });
    fireEvent.change(within(form).getByLabelText('Slug'), { target: { value: 'lab-id' } });
    fireEvent.change(within(form).getByLabelText('Issuer'), { target: { value: 'https://lab.x.example' } });
    fireEvent.change(within(form).getByLabelText('Client ID'), { target: { value: 'lab' } });
    check(form, /^Sync groups/, true);
    fireEvent.click(within(form).getByRole('button', { name: 'Add provider' }));
    await waitFor(() => expect(within(form).getByLabelText('Groups claim').getAttribute('aria-invalid')).toBe('true'));
    expect(within(form).getByLabelText('Organization').getAttribute('aria-invalid')).toBe('true');
    expect(sent(app.requests, 'POST', '/api/app/v1/instance/oidc-providers')).toHaveLength(0);
  });

  it('change with a mouse, the organization picked from its list', async () => {
    mouse();
    const app = api({
      'PATCH /api/app/v1/instance/oidc-providers/{provider_id}': (request) =>
        json({ ...TEST_ID, ...(request.body as object) }),
    });
    renderApp('/admin/sign-in', app);
    const form = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    await choose(within(form).getByLabelText('Organization'), 'Beta');
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance/oidc-providers/p-test').map((r) => r.body)).toEqual([
      { organization_id: 'o-beta' },
    ]);
  });

  it('edit one: slug and issuer fixed, only what changed sent, no secret unless typed', async () => {
    const app = api({
      'PATCH /api/app/v1/instance/oidc-providers/{provider_id}': (request) =>
        json({ ...TEST_ID, ...(request.body as object) }),
    });
    renderApp('/admin/sign-in', app);
    const form = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    expect((within(form).getByLabelText('Slug') as HTMLInputElement).readOnly).toBe(true);
    expect((within(form).getByLabelText('Issuer') as HTMLInputElement).readOnly).toBe(true);
    const secret = within(form).getByLabelText('Client secret') as HTMLInputElement;
    expect(secret.value).toBe('');
    expect(secret.getAttribute('autocomplete')).toBe('new-password');
    expect(within(form).getByText('2 default groups are set; the API sets them.')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Test Identity' } });
    check(form, /^Enabled/, false);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance/oidc-providers/p-test').map((r) => r.body)).toEqual([
      { name: 'Test Identity', enabled: false },
    ]);
  });

  it("keep what's typed for one provider to that provider, and ask before it's lost", async () => {
    const app = api();
    renderApp('/admin/sign-in', app);
    const edit = within(await card('Test ID')).getByRole('button', { name: 'Edit' });
    edit.focus();
    const form = await openForm(edit);
    expect(screen.getByRole('dialog', { name: 'Edit the provider Test ID' })).toBe(form);
    // The cards stay under it, out of reach: `modal`, and hidden to a screen reader.
    expect((await card('Old SSO', true)).closest('[aria-hidden="true"]')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Client secret'), { target: { value: 'typed for Test ID' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(within(form).getByText('Discard your changes?')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(edit);
    const next = await openForm(within(await card('Old SSO')).getByRole('button', { name: 'Edit' }));
    expect((within(next).getByLabelText('Name') as HTMLInputElement).value).toBe('Old SSO');
    expect((within(next).getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
    fireEvent.click(within(next).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Nothing changed.')).toBeTruthy();
    expect(app.requests.filter((request) => request.method === 'PATCH')).toEqual([]);
  });

  it('send a typed secret, and leave the field empty after the save', async () => {
    const app = api({
      'PATCH /api/app/v1/instance/oidc-providers/{provider_id}': (request) =>
        json({ ...TEST_ID, ...(request.body as object), client_secret: undefined }),
    });
    renderApp('/admin/sign-in', app);
    const form = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(form).getByLabelText('Client secret'), { target: { value: 's3cret' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance/oidc-providers/p-test').map((r) => r.body)).toEqual([
      { client_secret: 's3cret' },
    ]);
    const again = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    expect((within(again).getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
  });

  it('remove the client secret', async () => {
    const app = api({
      'PATCH /api/app/v1/instance/oidc-providers/{provider_id}': (request) =>
        json({ ...TEST_ID, has_client_secret: false, ...(request.body as object) }),
    });
    renderApp('/admin/sign-in', app);
    const form = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    check(form, /^Remove the client secret/, true);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent(app.requests, 'PATCH', '/api/app/v1/instance/oidc-providers/p-test').map((r) => r.body)).toEqual([
      { client_secret: null },
    ]);
  });

  it.each([
    ['slug', () => refused(409, 'oidc.slug_taken')],
    [
      'issuer',
      () =>
        json(
          problem(422, 'oidc.discovery_failed', {
            errors: [{ code: 'oidc.discovery_failed', path: ['body', 'issuer'], params: {} }],
          }),
          422,
        ),
    ],
  ])('show a refusal at the %s', async (field, answer) => {
    renderApp('/admin/sign-in', api({ 'POST /api/app/v1/instance/oidc-providers': answer }));
    const form = await openForm(await screen.findByRole('button', { name: 'Add a provider' }));
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Lab ID' } });
    fireEvent.change(within(form).getByLabelText('Slug'), { target: { value: 'test-id' } });
    fireEvent.change(within(form).getByLabelText('Issuer'), { target: { value: 'https://lab.x.example' } });
    fireEvent.change(within(form).getByLabelText('Client ID'), { target: { value: 'lab' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add provider' }));
    const label = field === 'slug' ? 'Slug' : 'Issuer';
    await waitFor(() => expect(within(form).getByLabelText(label).getAttribute('aria-invalid')).toBe('true'));
  });

  it('ask the admin to confirm it is them, then send the same change again', async () => {
    const seen: FakeRequest[] = [];
    renderApp(
      '/admin/sign-in',
      api({
        'PATCH /api/app/v1/instance/oidc-providers/{provider_id}': onceRefused(
          (request) => json({ ...TEST_ID, ...(request.body as object) }),
          seen,
        ),
      }),
    );
    const form = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Test Identity' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await confirmPassword();
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen.map((request) => request.body)).toEqual([{ name: 'Test Identity' }, { name: 'Test Identity' }]);
  });

  it('keep the form when the confirmation is cancelled', async () => {
    renderApp(
      '/admin/sign-in',
      api({ 'PATCH /api/app/v1/instance/oidc-providers/{provider_id}': () => refused(403, 'reauth.required') }),
    );
    const form = await openForm(within(await card('Test ID')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Test Identity' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await cancelConfirmation();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm it’s you' })).toBeNull());
    expect((within(form).getByLabelText('Name') as HTMLInputElement).value).toBe('Test Identity');
  });

  it('delete one after asking', async () => {
    const app = api({
      'DELETE /api/app/v1/instance/oidc-providers/{provider_id}': () => new Response(null, { status: 204 }),
    });
    renderApp('/admin/sign-in', app);
    const test = await card('Test ID');
    fireEvent.click(within(test).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(test).getByRole('button', { name: 'Yes, delete Test ID' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Test ID', level: 2 })).toBeNull());
    expect(sent(app.requests, 'DELETE', '/api/app/v1/instance/oidc-providers/p-test')).toHaveLength(1);
    // The focus goes to what says it's deleted.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Test ID was deleted.'));
  });
});
