import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unwrap } from '../src/api/problems';
import { away } from '../src/routing/away';
import { useClients } from '../src/session/session';
import { useConfirm } from '../src/settings/confirm';
import { IDENTITY, me } from './account';
import { type FakeRequest, json, refused } from './fake-api';
import { apiFor, renderTree, sessionOut } from './render';

/** A page whose button asks for new recovery codes through `useConfirm`, and shows how that ended. */
function Probe() {
  const confirm = useConfirm();
  const { app } = useClients();
  const [result, setResult] = useState('');
  return (
    <main>
      <button
        type="button"
        onClick={() =>
          confirm(() => unwrap(app.POST('/v1/me/recovery-codes'))).then(
            (answer) => setResult(answer.recovery_codes.join(',')),
            () => setResult('rejected'),
          )
        }
      >
        Go
      </button>
      <output>{result}</output>
    </main>
  );
}

/** The recovery codes' route: refused for a fresh confirmation `refusals` times, then answered. */
function api(options: { refusals?: number; me?: Record<string, unknown>; routes?: Parameters<typeof apiFor>[2] } = {}) {
  let left = options.refusals ?? 1;
  const calls = { codes: 0 };
  const fake = apiFor(sessionOut(), undefined, {
    'GET /api/app/v1/me': () => json(me(options.me)),
    'GET /api/app/v1/me/identities': () => json({ items: [IDENTITY] }),
    'POST /api/app/v1/me/recovery-codes': () => {
      calls.codes += 1;
      if (left > 0) {
        left -= 1;
        return refused(403, 'reauth.required');
      }
      return json({ recovery_codes: ['aaaa-bbbb', 'cccc-dddd'] });
    },
    'POST /api/app/v1/auth/confirm': () => json({ until: '2026-12-08T12:05:00Z' }),
    ...options.routes,
  });
  return { fake, calls };
}

const render = (fake: ReturnType<typeof apiFor>) =>
  renderTree(
    '/settings/x',
    fake,
    <Routes>
      <Route path="/settings/x" element={<Probe />} />
      <Route path="*" element={<p>elsewhere</p>} />
    </Routes>,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useConfirm', () => {
  it('runs the action when it needs no confirmation', async () => {
    const { fake } = api({ refusals: 0 });
    render(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Go' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('aaaa-bbbb,cccc-dddd'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for the password and the code, confirms, and runs the action once more', async () => {
    let confirmed: FakeRequest | null = null;
    const { fake, calls } = api({
      me: { totp: true },
      routes: {
        'POST /api/app/v1/auth/confirm': (request) => {
          confirmed = request;
          return json({ until: '2026-12-08T12:05:00Z' });
        },
      },
    });
    render(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Go' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    fireEvent.change(await within(dialog).findByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.change(await within(dialog).findByLabelText(/Code/), { target: { value: '123 456' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('aaaa-bbbb,cccc-dddd'));
    expect((confirmed as FakeRequest | null)?.body).toEqual({ password: 'correct horse', code: '123456' });
    expect(calls.codes).toBe(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a wrong password at its field and signs nobody out', async () => {
    const { fake } = api({ routes: { 'POST /api/app/v1/auth/confirm': () => refused(401, 'auth.invalid') } });
    const tree = render(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Go' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await within(dialog).findByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    const field = within(dialog).getByLabelText('Password');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    await waitFor(() => expect(tree.location()).toBe('/settings/x'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('rejects when the person cancels', async () => {
    const { fake, calls } = api();
    render(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Go' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText('Password');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('rejected'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.codes).toBe(1);
  });

  it('can be cancelled while the account is still being read', async () => {
    let answer: (response: Response) => void = () => undefined;
    const { fake } = api({
      routes: { 'GET /api/app/v1/me': () => new Promise<Response>((resolve) => (answer = resolve)) },
    });
    render(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Go' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('rejected'));
    answer(json(me()));
  });

  it('confirms at a linked provider for an account without a password', async () => {
    const go = vi.spyOn(away, 'go').mockImplementation(() => undefined);
    let started: FakeRequest | null = null;
    const { fake } = api({
      me: { has_password: false, totp: true },
      routes: {
        'POST /api/app/v1/auth/confirm/oidc/{slug}': (request) => {
          started = request;
          return json({ redirect: 'https://id.example/authorize?state=s' });
        },
      },
    });
    render(fake);
    fireEvent.click(await screen.findByRole('button', { name: 'Go' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await within(dialog).findByLabelText(/Code/), { target: { value: '654321' } });
    expect(within(dialog).queryByLabelText('Password')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm with Example ID' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('https://id.example/authorize?state=s'));
    const request = started as FakeRequest | null;
    expect(request?.params.slug).toBe('example-id');
    expect(request?.body).toEqual({ next: '/settings/x', code: '654321' });
  });
});
