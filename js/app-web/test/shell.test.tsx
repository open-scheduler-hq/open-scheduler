import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NARROW_PX as ELEMENTS_NARROW_PX } from '../../elements/src/narrow';
import { useSessionLoading } from '../src/session/session';
import { NARROW_PX } from '../src/shell/narrow';
import { OrganizationSwitcher } from '../src/shell/organization-switcher';
import { appTheme } from '../src/theme/theme';
import { mouse } from './controls';
import { appCss } from './css';
import { json } from './fake-api';
import { mediaOf } from './pointer';
import { apiFor, renderApp, renderTree, sessionOut } from './render';
import { workspaceOut } from './shelf';

/** The organizations' menu, opened before React runs the effects of its first drawing (a click that quick). */
function OrganizationsAtOnce() {
  const { session } = useSessionLoading();
  return session ? <PressedAtOnce /> : null;
}

function PressedAtOnce() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => root.current?.querySelector('button')?.click(), []);
  return (
    <div ref={root}>
      <OrganizationSwitcher organization="a" />
    </div>
  );
}

/** The organizations' menu on pages of one organization, then of another. */
function MovedSwitcher() {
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
    mediaOf((query) => narrow && query.includes(`max-width: ${NARROW_PX - 0.02}px`)),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the narrow breakpoint', () => {
  it("is the elements', the theme's and the stylesheet's", () => {
    expect(NARROW_PX).toBe(ELEMENTS_NARROW_PX);
    expect(appTheme('en').breakpoints.values.sm).toBe(NARROW_PX); // what the parts' own styles go by
    const widths = [...appCss().matchAll(/@media \((?:max|min)-width: ([\d.]+)px\)/g)].map((match) => Number(match[1]));
    for (const width of widths) expect([NARROW_PX - 0.02, NARROW_PX]).toContain(width);
  });
});

describe('the header', () => {
  const organizations = () =>
    screen
      .getAllByRole('menuitem')
      .map((item) => `${item.textContent}${item.getAttribute('aria-current') === 'true' ? ' (here)' : ''}`);

  it("lists the session's organizations and switches to another", async () => {
    const app = renderApp('/o/a', shellApi());
    fireEvent.click(await screen.findByRole('button', { name: 'Organization: Acme. Switch organization' }));
    await screen.findByRole('menu', { name: 'Organization: Acme. Switch organization' });
    expect(organizations()).toEqual(['Acme (here)', 'Beta']);
    // Moving through the list alone doesn't switch (WCAG 3.2.2).
    const user = userEvent.setup();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Beta' }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(app.location()).toBe('/o/a');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Beta' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'), { timeout: 5000 }); // a request first: slow under load
    expect(await screen.findByRole('button', { name: 'Organization: Beta. Switch organization' })).toBeTruthy();
  });

  it('switches the organization, and opens the person’s pages, with a mouse', async () => {
    mouse();
    const app = renderApp('/o/a', shellApi());
    await screen.findByRole('heading', { level: 1 });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Organization: Acme. Switch organization' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Beta' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'), { timeout: 5000 });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Alice' }));
    await user.click(await screen.findByRole('menuitem', { name: 'My bookings' }));
    await waitFor(() => expect(app.location()).toBe('/o/b/my'));
  });

  it('names the organization it is in, also back in one that was left', async () => {
    renderTree('/', apiFor(sessionOut()), <MovedSwitcher />);
    const switcher = await screen.findByRole('button', { name: /^Organization: / });
    const moved: (string | null)[] = [switcher.textContent];
    for (const to of ['To b', 'To a']) {
      fireEvent.click(screen.getByRole('button', { name: to }));
      moved.push(switcher.textContent);
    }
    expect(moved).toEqual(['Acme', 'Beta', 'Acme']);
  });

  it('keeps its menu open when it was pressed as soon as it was drawn', async () => {
    // The suite's flaky switch above: what was done between the drawing and its effects was undone.
    renderTree('/', apiFor(sessionOut()), <OrganizationsAtOnce />);
    await screen.findByRole('menu');
    expect(organizations()).toEqual(['Acme (here)', 'Beta']);
  });

  it('names a single organization without a switcher', async () => {
    renderApp('/o/a', shellApi({}, sessionOut({ organizations: [{ id: 'a', name: 'Acme' }] })));
    expect(await within(await screen.findByRole('banner')).findByText('Acme')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Organization: / })).toBeNull();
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
    expect((await screen.findByRole('menuitem', { name: 'My bookings' })).getAttribute('href')).toBe('/o/b/my');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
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

  it('folds the organizations into the person’s menu on a narrow screen, which Escape closes', async () => {
    narrowScreen(true);
    const app = renderApp('/o/a', shellApi());
    await screen.findByRole('heading', { level: 1 }); // it takes the focus once drawn
    const button = screen.getByRole('button', { name: 'Alice' });
    expect(screen.queryByRole('button', { name: /^Organization: / })).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(button);
    await screen.findByRole('menu', { name: 'Alice' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const group = within(screen.getByRole('group', { name: 'Organization' }));
    expect(group.getByRole('menuitem', { name: 'Acme' }).getAttribute('aria-current')).toBe('true');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(document.activeElement).toBe(button));
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Beta' }));
    await waitFor(() => expect(app.location()).toBe('/o/b'), { timeout: 5000 });
  });

  it('names a single organization in the person’s menu on a narrow screen', async () => {
    narrowScreen(true);
    renderApp('/o/a', shellApi({}, sessionOut({ organizations: [{ id: 'a', name: 'Acme' }] })));
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    expect(within(await screen.findByRole('menu')).getByText('Acme')).toBeTruthy();
  });

  it('keeps the organizations in the header on a wide screen, not in the person’s menu', async () => {
    narrowScreen(false);
    renderApp('/o/a', shellApi());
    await screen.findByRole('button', { name: /^Organization: Acme/ });
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    await screen.findByRole('menu', { name: 'Alice' });
    expect(screen.queryByRole('menuitem', { name: 'Beta' })).toBeNull();
  });

  it('gives the page a choice in the person’s menu opens the focus', async () => {
    const app = renderApp('/o/a', shellApi());
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'My bookings' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/my'));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'My bookings' }));
  });

  it('shows the person’s initials, their name and their email', async () => {
    renderApp('/o/a', shellApi({}, sessionOut({ user: { ...sessionOut().user, display_name: 'Alice van Dyck' } })));
    const button = await screen.findByRole('button', { name: 'Alice van Dyck' });
    expect(button.textContent).toBe('AD');
    fireEvent.click(button);
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('Alice van Dyck')).toBeTruthy();
    expect(menu.getByText('alice@x.example')).toBeTruthy();
  });

  it('signs out from the user menu', async () => {
    const api = shellApi();
    const app = renderApp('/o/a', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(app.location()).toBe('/sign-in'));
    expect(api.requests.some((request) => request.path === '/api/app/v1/auth/logout')).toBe(true);
  });

  it('lists the workspaces in the sidebar, and all the bookings in the user menu', async () => {
    renderApp('/o/a', shellApi());
    const nav = await screen.findByRole('navigation', { name: 'Navigation' });
    expect((await within(nav).findByRole('link', { name: 'Team' })).getAttribute('href')).toBe('/o/a/w/w-1');
    fireEvent.click(screen.getByRole('button', { name: 'Alice' }));
    expect((await screen.findByRole('menuitem', { name: 'My bookings' })).getAttribute('href')).toBe('/o/a/my');
  });
});

describe('the sidebar', () => {
  const nav = () => screen.findByRole('navigation', { name: 'Navigation' });
  beforeEach(() => window.localStorage.clear());

  it('has a window with a sidebar on its button, the same whether it is collapsed or not', async () => {
    renderApp('/o/a/my', shellApi());
    const button = await within(await nav()).findByRole('button', { name: 'Collapse sidebar' });
    const icon = button.querySelector('svg')?.outerHTML;
    expect(icon).toContain('<path');
    await userEvent.setup().click(button);
    expect(button.getAttribute('aria-label')).toBe('Expand sidebar');
    expect(button.querySelector('svg')?.outerHTML).toBe(icon);
  });

  it('is collapsed to its icons and expanded again by one button, which keeps the focus', async () => {
    renderApp('/o/a/my', shellApi());
    const button = await within(await nav()).findByRole('button', { name: 'Collapse sidebar' });
    expect(within(await nav()).getByRole('heading', { name: 'Workspaces' })).toBeTruthy();
    const user = userEvent.setup();
    await user.click(button);
    expect(within(await nav()).getByRole('button', { name: 'Expand sidebar' })).toBe(button);
    expect(document.activeElement).toBe(button);
    // Its pages are there, by their names, and so are its groups for a screen reader.
    expect(
      within(await nav())
        .getByRole('link', { name: 'Team' })
        .getAttribute('href'),
    ).toBe('/o/a/w/w-1');
    expect(within(await nav()).getByRole('heading', { name: 'Workspaces' })).toBeTruthy();
    await user.click(button);
    expect(within(await nav()).getByRole('button', { name: 'Collapse sidebar' })).toBe(button);
  });

  it('says an icon’s name beside it while it is collapsed, and only then', async () => {
    renderApp('/o/a/my', shellApi());
    const user = userEvent.setup();
    const team = await within(await nav()).findByRole('link', { name: 'Team' });
    await user.hover(team);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.click(within(await nav()).getByRole('button', { name: 'Collapse sidebar' }));
    await user.hover(within(await nav()).getByRole('link', { name: 'Team' }));
    expect(await screen.findByRole('tooltip', { name: 'Team' })).toBeTruthy();
  });

  it('tells workspaces with the same initials apart by their letters while it is collapsed', async () => {
    const names = ['Team Nord', 'Labor', 'Team Nebel'];
    const items = names.map((name, index) => workspaceOut(`w-${index}`, name));
    renderApp('/o/a/my', shellApi({ 'GET /api/v1/workspaces': () => json({ items, next_cursor: null }) }));
    await within(await nav()).findByRole('link', { name: 'Labor' });
    await userEvent.setup().click(within(await nav()).getByRole('button', { name: 'Collapse sidebar' }));
    const bar = within(await nav());
    const letters = names.map((name) =>
      bar.getByRole('link', { name }).querySelector('[data-initials]')?.getAttribute('data-initials'),
    );
    expect(letters).toEqual(['TO', 'L', 'TE']);
  });

  it('leads to the list of the workspaces while it is collapsed too, from the last of their icons', async () => {
    const app = renderApp('/o/a/my', shellApi());
    const links = async () => {
      const found = await within(await nav()).findAllByRole('link');
      return found.map((link) => [link.getAttribute('aria-label') ?? link.textContent, link.getAttribute('href')]);
    };
    const list = ['All workspaces', '/o/a/workspaces'];
    const team = ['Team', '/o/a/w/w-1'];
    await within(await nav()).findByRole('link', { name: 'Team' });
    expect((await links()).slice(-2)).toEqual([['Workspaces', '/o/a/workspaces'], team]); // the group's name
    const user = userEvent.setup();
    await user.click(within(await nav()).getByRole('button', { name: 'Collapse sidebar' }));
    expect((await links()).slice(-2)).toEqual([team, list]);
    expect(await links()).toHaveLength(new Set((await links()).map(([, to]) => to)).size);
    const link = within(await nav()).getByRole('link', { name: 'All workspaces' });
    // An icon, where a workspace has its initials.
    expect([link.querySelector('svg') !== null, link.querySelector('[data-initials]')]).toEqual([true, null]);
    await user.hover(link);
    expect(await screen.findByRole('tooltip', { name: 'All workspaces' })).toBeTruthy();
    await user.click(link);
    await waitFor(() => expect(app.location()).toBe('/o/a/workspaces'));
  });

  it.each([
    ['/o/a/workspaces', 'page'],
    ['/o/a', 'true'], // without products, the organization's own address shows the list
    ['/o/a/w/w-1', null],
  ])('marks what leads to the list where the list is shown: %s', async (address, current) => {
    renderApp(address, shellApi());
    const marked = async (name: string) =>
      (await within(await nav()).findByRole('link', { name })).getAttribute('aria-current');
    expect(await marked('Workspaces')).toBe(current);
    fireEvent.click(within(await nav()).getByRole('button', { name: 'Collapse sidebar' }));
    expect(await marked('All workspaces')).toBe(current);
  });

  it('is as the person left it, in another organization too', async () => {
    const first = renderApp('/o/a/my', shellApi());
    fireEvent.click(await within(await nav()).findByRole('button', { name: 'Collapse sidebar' }));
    first.unmount();
    const second = renderApp('/o/b/my', shellApi());
    fireEvent.click(await within(await nav()).findByRole('button', { name: 'Expand sidebar' }));
    second.unmount();
    renderApp('/o/a/my', shellApi());
    expect(await within(await nav()).findByRole('button', { name: 'Collapse sidebar' })).toBeTruthy();
  });

  it('is another person’s own', async () => {
    window.localStorage.setItem('os.sidebar.somebody-else', 'collapsed');
    renderApp('/o/a/my', shellApi());
    expect(await within(await nav()).findByRole('button', { name: 'Collapse sidebar' })).toBeTruthy();
  });

  it('can be collapsed where the browser keeps nothing', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    renderApp('/o/a/my', shellApi());
    fireEvent.click(await within(await nav()).findByRole('button', { name: 'Collapse sidebar' }));
    expect(within(await nav()).getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
  });

  it('is no matter of the phone’s bar', async () => {
    narrowScreen(true);
    renderApp('/o/a/my', shellApi());
    expect(await within(await nav()).findByRole('button', { name: 'More' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /sidebar/ })).toBeNull();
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
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
      expect((await screen.findByRole('alert')).textContent).toBe(
        "Couldn't sign out. Check your connection and try again.",
      );
      await waitFor(() => expect(app.location()).toBe('/o/a'));
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      expect(await screen.findByRole('button', { name: 'Alice' })).toBeTruthy();
    });
  }

  it('counts a session that already ended as signed out', async () => {
    const app = renderApp(
      '/o/a',
      shellApi({ 'POST /api/app/v1/auth/logout': () => new Response(null, { status: 401 }) }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(app.location()).toMatch(/^\/sign-in/));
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
