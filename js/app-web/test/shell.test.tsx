import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX as ELEMENTS_NARROW_PX } from '../../elements/src/narrow';
import { useSessionLoading } from '../src/session/session';
import { Disclosure } from '../src/shell/disclosure';
import { NARROW_PX } from '../src/shell/narrow';
import { OrganizationSwitcher } from '../src/shell/organization-switcher';
import { json } from './fake-api';
import { apiFor, renderApp, renderTree, sessionOut } from './render';

/** The organizations' list, with the other one chosen before React runs the effects of its first drawing. */
function ChosenAtOnce() {
  const { session } = useSessionLoading();
  return session ? <ChosenList /> : null;
}

function ChosenList() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = root.current?.querySelector('select');
    if (!list) return;
    list.value = 'b';
    list.dispatchEvent(new Event('change', { bubbles: true }));
  }, []);
  return (
    <div ref={root}>
      <OrganizationSwitcher organization="a" />
    </div>
  );
}

/** The organizations' list on pages of one organization, then of another. */
function MovedList() {
  const { session } = useSessionLoading();
  const [organization, setOrganization] = useState('a');
  if (!session) return null;
  return (
    <>
      <OrganizationSwitcher organization={organization} />
      {['a', 'b'].map((id) => (
        <button key={id} type="button" onClick={() => setOrganization(id)}>{`To ${id}`}</button>
      ))}
    </>
  );
}

const workspaces = (approve: boolean) => ({
  items: [
    {
      id: 'w-1',
      name: 'Team',
      time_zone: 'Europe/Berlin',
      description: null,
      metadata: {},
      external_id: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ],
  next_cursor: null,
  actions: { 'w-1': approve ? ['book', 'approve'] : ['book'] },
});

function shellApi(overrides: Parameters<typeof apiFor>[2] = {}, session = sessionOut()) {
  return apiFor(session, undefined, {
    'GET /api/v1/workspaces': () => json(workspaces(false)),
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/v1/bookings': () => json({ items: [], next_cursor: null }),
    'GET /api/v1/series': () => json({ items: [], next_cursor: null }),
    'POST /api/app/v1/auth/logout': () => new Response(null, { status: 204 }),
    ...overrides,
  });
}

function narrowScreen(narrow: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: narrow && query.includes(`max-width: ${NARROW_PX - 0.02}px`),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the narrow breakpoint', () => {
  it("is the elements' and the stylesheet's", () => {
    expect(NARROW_PX).toBe(ELEMENTS_NARROW_PX);
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', 'app.css'), 'utf8');
    const widths = [...css.matchAll(/@media \((?:max|min)-width: ([\d.]+)px\)/g)].map((match) => Number(match[1]));
    expect(widths.length).toBeGreaterThan(0);
    for (const width of widths) expect([NARROW_PX - 0.02, NARROW_PX]).toContain(width);
  });
});

describe('the header', () => {
  it("lists the session's organizations and switches to another", async () => {
    const app = renderApp('/o/a', shellApi());
    const switcher = await screen.findByRole('combobox', { name: 'Organization' });
    expect(
      within(switcher)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Acme', 'Beta']);
    // Choosing alone doesn't switch (WCAG 3.2.2: an arrow key on a closed list changes it on some platforms).
    fireEvent.change(switcher, { target: { value: 'b' } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await waitFor(() => expect(app.location()).toBe('/o/a'));
    fireEvent.click(screen.getByRole('button', { name: 'Switch organization' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'), { timeout: 5000 }); // a request first: slow under load
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Organization' }) as HTMLSelectElement).value).toBe('b'),
    );
  });

  it('starts the list at the organization it is in, also back in one where another was chosen', async () => {
    renderTree('/', apiFor(sessionOut()), <MovedList />);
    const list = (await screen.findByRole('combobox', { name: 'Organization' })) as HTMLSelectElement;
    fireEvent.change(list, { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'To b' }));
    expect(list.value).toBe('b');
    fireEvent.click(screen.getByRole('button', { name: 'To a' }));
    expect(list.value).toBe('a');
  });

  it('keeps an organization chosen as soon as the list is drawn', async () => {
    // The suite's flaky switch above: a choice between the list's drawing and its effects was undone.
    renderTree('/', apiFor(sessionOut()), <ChosenAtOnce />);
    const switcher = await screen.findByRole('combobox', { name: 'Organization' });
    expect((switcher as HTMLSelectElement).value).toBe('b');
  });

  it('names a single organization without a switcher', async () => {
    renderApp('/o/a', shellApi({}, sessionOut({ organizations: [{ id: 'a', name: 'Acme' }] })));
    expect(await screen.findByText('Acme', { selector: '.organization-name' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Organization' })).toBeNull();
  });

  it('shows the unread count on the bell', async () => {
    renderApp('/o/a', shellApi({ 'GET /api/v1/notices/count': () => json({ unread: 3 }) }));
    const bell = await screen.findByRole('link', { name: 'Notifications, 3 unread' });
    expect(bell.getAttribute('href')).toBe('/o/a/inbox');
  });

  it('shows the approvals only to approvers, counting past 99 as 99+', async () => {
    const first = renderApp('/o/a', shellApi());
    await screen.findAllByRole('link', { name: 'Team' });
    await waitFor(() => expect(screen.queryByRole('link', { name: /^Approvals/ })).toBeNull());
    first.unmount();
    const api = shellApi({
      'GET /api/v1/workspaces': () => json(workspaces(true)),
      'GET /api/v1/bookings': () =>
        json({ items: Array.from({ length: 100 }, (_, i) => ({ id: `b-${i}` })), next_cursor: 'more' }),
    });
    renderApp('/o/a', api);
    const approvals = await screen.findByRole('link', { name: 'Approvals, 99+ waiting' });
    expect(approvals.getAttribute('href')).toBe('/o/a/approvals');
    const read = api.requests.find((request) => request.path === '/api/v1/bookings');
    expect(Object.fromEntries(read?.query ?? [])).toEqual({ approvable: 'true', limit: '100' });
  });

  it("links into the session's current organization on an account page, and reads that organization", async () => {
    const api = shellApi({}, sessionOut({ current_organization: 'b' }));
    renderApp('/settings/profile', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' })); // the user menu holds them (M10 spec §2.4)
    expect((await screen.findByRole('link', { name: 'My bookings' })).getAttribute('href')).toBe('/o/b/my');
    // Another tab may have moved the server's current organization: the requests name the one this header shows.
    await waitFor(() => expect(api.requests.some((request) => request.path === '/api/v1/notices/count')).toBe(true));
    for (const request of api.requests.filter((request) => request.path.startsWith('/api/v1/'))) {
      expect(request.headers.get('x-open-scheduler-organization'), request.path).toBe('b');
    }
    const header = screen.getByRole('banner');
    expect(
      within(header)
        .getByRole('link', { name: /^Notifications/ })
        .getAttribute('href'),
    ).toBe('/o/b/inbox');
  });

  it('polls nothing for a person without an organization', async () => {
    const api = shellApi({}, sessionOut({ organizations: [], current_organization: null }));
    renderApp('/welcome', api);
    await screen.findByRole('button', { name: 'Alice' });
    expect(api.requests.map((request) => request.path)).toEqual(['/api/app/v1/status', '/api/app/v1/session']);
    expect(screen.queryByRole('link', { name: /^Notifications/ })).toBeNull();
  });

  it('folds behind a menu button on a narrow screen, which Escape closes', async () => {
    narrowScreen(true);
    renderApp('/o/a', shellApi());
    const button = await screen.findByRole('button', { name: 'Menu' });
    const menu = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(menu?.hidden).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(menu?.hidden).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('has no menu button on a wide screen', async () => {
    narrowScreen(false);
    renderApp('/o/a', shellApi());
    await screen.findByRole('button', { name: 'Alice' });
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
  });

  it('signs out from the user menu', async () => {
    const api = shellApi();
    const app = renderApp('/o/a', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(app.location()).toBe('/sign-in'));
    expect(api.requests.some((request) => request.path === '/api/app/v1/auth/logout')).toBe(true);
  });

  it('lists the workspaces in the sidebar, and all the bookings in the user menu', async () => {
    renderApp('/o/a', shellApi());
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    expect((await within(nav).findByRole('link', { name: 'Team' })).getAttribute('href')).toBe('/o/a/w/w-1');
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    expect(screen.getByRole('link', { name: 'My bookings' }).getAttribute('href')).toBe('/o/a/my');
  });
});

describe('signing out', () => {
  const failures: [string, () => Response][] = [
    ['the server fails', () => new Response(null, { status: 500 })],
    [
      'the network fails',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ];
  for (const [name, answer] of failures) {
    it(`stays signed in, and says so, when ${name}`, async () => {
      const app = renderApp('/o/a', shellApi({ 'POST /api/app/v1/auth/logout': answer }));
      fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      expect((await screen.findByRole('alert')).textContent).toBe(
        "Couldn't sign out. Check your connection and try again.",
      );
      await waitFor(() => expect(app.location()).toBe('/o/a'));
      expect(screen.getByRole('button', { name: 'Alice' })).toBeTruthy();
    });
  }

  it('counts a session that already ended as signed out', async () => {
    const app = renderApp(
      '/o/a',
      shellApi({ 'POST /api/app/v1/auth/logout': () => new Response(null, { status: 401 }) }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(app.location()).toMatch(/^\/sign-in/));
  });
});

/** Opens its menu as soon as it's drawn, before the page's effects run (a click that quick). */
function OpenedAtOnce() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLButtonElement>('.disclosure-button')?.click();
  }, []);
  return (
    <div ref={root}>
      <Disclosure label="Alice">
        <button type="button">Sign out</button>
      </Disclosure>
    </div>
  );
}

describe('a menu', () => {
  it('opened as soon as it is drawn stays open: only a later navigation closes it', async () => {
    // The suite's flaky sign-out tests: a click between the header's drawing and its effects was undone.
    renderTree('/', apiFor(sessionOut()), <OpenedAtOnce />);
    expect((await screen.findByRole('button', { name: 'Alice' })).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});

describe('a new version (vite:preloadError)', () => {
  it('offers a reload when a part of the old version can no longer be loaded', async () => {
    renderApp('/o/a', shellApi());
    await screen.findAllByRole('link', { name: 'Team' });
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload });
    expect(screen.queryByText(/A new version/)).toBeNull();
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect((await screen.findByRole('alert')).textContent).toContain('A new version');
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalled();
  });
});
