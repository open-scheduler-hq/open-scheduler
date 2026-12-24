/**
 * The products in the shell (M10 spec §2.4, §2.5, §8): the sidebar, the switcher, the phone bar, the product pages and
 * their refusals, the landing, the workspace addresses, Admin → Products and the wizard, and the start page.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductStateOut, WizardQuestionOut } from '../src/api/types';
import { productBase, productPagePath } from '../src/products/addresses';
import { visiblePages } from '../src/products/shell-data';
import { readAnswers } from '../src/products/wizard';
import { NARROW_PX } from '../src/shell/narrow';
import { organizationOut } from './admin';
import { type Handler, json } from './fake-api';
import { apiFor, renderApp, sessionOut } from './render';

/** The last props each mocked view got. */
const seen = vi.hoisted(() => ({ props: {} as Record<string, Record<string, unknown>> }));

vi.mock('@open-scheduler/react', () => {
  const view = (name: string) => (props: Record<string, unknown>) => {
    seen.props[name] = props;
    return <div data-testid={name} />;
  };
  return { Timeline: view('timeline'), BookingList: view('list'), BookingForm: view('form'), Balances: view('b') };
});
vi.mock('@open-scheduler/react/calendar', () => ({
  Calendar: (props: Record<string, unknown>) => {
    seen.props.calendar = props;
    return <div data-testid="calendar" />;
  },
}));

function workspaceOut(id: string, name: string, product: string | null = null) {
  return {
    id,
    name,
    time_zone: 'Europe/Berlin',
    description: null,
    metadata: {},
    external_id: null,
    product,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

type Page = ProductStateOut['pages'][number];

function page(id: string, label: string, permissions: string[] = [], delivery: Record<string, string> = {}): Page {
  return { id, label, icon: 'grid', delivery: { kind: 'generic', view: 'list', ...delivery }, permissions };
}

function productOut(id: string, name: string, overrides: Partial<ProductStateOut> = {}): ProductStateOut {
  return {
    id,
    plugin: 'shelf',
    name,
    description: `${name} for everyone`,
    pages: [page('home', `${name} home`)],
    home: 'home',
    added: true,
    enabled: true,
    workspace_id: `w-${id}`,
    ...overrides,
  };
}

const DESKS = productOut('shelf.desks', 'Desks', {
  pages: [page('home', 'Desk board'), page('book', 'Book a desk'), page('manage', 'Manage desks', ['workspace.admin'])],
});
const ROOMS = productOut('shelf.rooms', 'Rooms');

interface World {
  products?: ProductStateOut[];
  workspaces?: ReturnType<typeof workspaceOut>[];
  /** The person's permissions in each workspace. */
  held?: Record<string, string[]>;
  tenantAdmin?: boolean;
  workspaceAdmin?: boolean;
  more?: Record<string, Handler>;
  session?: ReturnType<typeof sessionOut>;
}

function world(options: World = {}) {
  const products = options.products ?? [DESKS];
  const workspaces = options.workspaces ?? [
    ...products
      .filter((item) => item.workspace_id)
      .map((item) => workspaceOut(item.workspace_id ?? '', item.id, item.id)),
    workspaceOut('w-team', 'Team'),
  ];
  const held = options.held ?? {};
  return apiFor(options.session ?? sessionOut(), undefined, {
    'GET /api/app/v1/products': () => json(products),
    'GET /api/v1/workspaces': () =>
      json({
        items: workspaces,
        next_cursor: null,
        actions: Object.fromEntries(
          workspaces.map((item) => [item.id, options.workspaceAdmin ? ['book', 'admin'] : ['book']]),
        ),
      }),
    'GET /api/v1/workspaces/{workspace_id}': (request) =>
      json(workspaces.find((item) => item.id === request.params.workspace_id) ?? workspaces[0]),
    'GET /api/v1/me': (request) => {
      const workspace = request.query.get('workspace_id');
      return json({
        user: { id: 'u-alice', display_name: 'Alice', groups: [] },
        tenant_admin: options.tenantAdmin === true,
        permissions: workspace === null ? null : (held[workspace] ?? []),
      });
    },
    'GET /api/v1/notices/count': () => json({ unread: 0 }),
    'GET /api/app/v1/sample-organization': () =>
      json({ id: null, member: false, admins: [], may_create: true, offered: true, incomplete: false }),
    'GET /api/app/v1/organization/members': () => json({ items: [{ id: 'u-alice' }], next_cursor: null }),
    ...(options.more ?? {}),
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
        addListener: () => undefined,
        removeListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

const sidebar = () => screen.findByRole('navigation', { name: 'Navigation' });
const linkNames = (element: HTMLElement) =>
  within(element)
    .getAllByRole('link')
    .map((link) => link.textContent);

beforeEach(() => {
  window.localStorage.clear();
  seen.props = {};
});
afterEach(() => vi.restoreAllMocks());

describe('the addresses', () => {
  it('put the built-in products at their own names and any other under p/', () => {
    expect(productBase('a', 'products.leave')).toBe('/o/a/leave');
    expect(productBase('a', 'shelf.desks')).toBe('/o/a/p/shelf.desks');
    expect(productPagePath('a', DESKS, 'home')).toBe('/o/a/p/shelf.desks');
    expect(productPagePath('a', DESKS, 'book')).toBe('/o/a/p/shelf.desks/book');
  });

  it('show a page for any of its permissions, or for everyone without', () => {
    const pages = [page('a', 'A'), page('b', 'B', ['x', 'y']), page('c', 'C', ['z'])];
    expect(visiblePages(pages, new Set(['y'])).map((item) => item.id)).toEqual(['a', 'b']);
    expect(visiblePages(pages, new Set()).map((item) => item.id)).toEqual(['a']);
  });

  it('name no page that moved under Advanced the old way (M10 spec §2.5)', () => {
    const old = /admin\/(workspaces|resources|resource-types|calendars)\b/;
    const files = (folder: string): string[] =>
      readdirSync(folder).flatMap((name) => {
        const path = join(folder, name);
        return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
      });
    const named = files(join(__dirname, '../src')).filter((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .some((line) => old.test(line) && !/^\s*import|from '/.test(line)),
    );
    expect(named).toEqual([]);
  });
});

describe('the sidebar', () => {
  it("shows the product's pages a member may use, and no organization pages", async () => {
    renderApp('/o/a/p/shelf.desks', world());
    const nav = await sidebar();
    await waitFor(() => expect(linkNames(nav)).toEqual(['Desk board', 'Book a desk', 'Other workspaces', 'Team']));
    expect(within(nav).getByRole('link', { name: 'Desk board' }).getAttribute('aria-current')).toBe('page');
  });

  it("shows a page to those who hold any of its permissions, and the organization's pages to its admins", async () => {
    renderApp('/o/a/p/shelf.desks/book', world({ tenantAdmin: true, held: { 'w-shelf.desks': ['workspace.admin'] } }));
    const nav = await sidebar();
    await waitFor(() =>
      expect(linkNames(nav)).toEqual([
        'Desk board',
        'Book a desk',
        'Manage desks',
        'Products',
        'Advanced',
        'Organization admin',
        'Other workspaces',
        'Team',
      ]),
    );
  });

  it("gives a workspace's admin Advanced, without Products or Organization admin", async () => {
    renderApp('/o/a/p/shelf.desks', world({ workspaceAdmin: true }));
    const nav = await sidebar();
    await waitFor(() => expect(within(nav).getByRole('link', { name: 'Advanced' })).toBeTruthy());
    expect(within(nav).queryByRole('link', { name: 'Products' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Organization admin' })).toBeNull();
  });

  it('leaves out a switched-off product and its workspace, for everyone', async () => {
    renderApp('/o/a', world({ products: [{ ...DESKS, enabled: false }] }));
    const nav = await sidebar();
    await waitFor(() => expect(linkNames(nav)).toEqual(['Workspaces', 'Team']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Other workspaces' })).toBeTruthy();
  });

  it('shows each organization its own products', async () => {
    const api = world({
      more: {
        'GET /api/app/v1/products': (request) =>
          json(request.headers.get('x-open-scheduler-organization') === 'b' ? [ROOMS] : [DESKS]),
      },
      workspaces: [
        workspaceOut('w-shelf.desks', 'Desks', 'shelf.desks'),
        workspaceOut('w-shelf.rooms', 'Rooms', 'shelf.rooms'),
      ],
    });
    const app = renderApp('/o/a', api);
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.desks'));
    app.go('/o/b');
    await waitFor(() => expect(app.location()).toBe('/o/b/p/shelf.rooms'));
    const nav = await sidebar();
    await waitFor(() => expect(within(nav).getByRole('link', { name: 'Rooms home' })).toBeTruthy());
    expect(within(nav).queryByRole('link', { name: 'Desk board' })).toBeNull();
  });
});

describe('the product switcher', () => {
  it('shows only with more than one product, and switches', async () => {
    const first = renderApp('/o/a/p/shelf.desks', world());
    await sidebar();
    await screen.findByRole('link', { name: 'Desk board' });
    expect(screen.queryByRole('button', { name: /Switch product/ })).toBeNull();
    first.unmount();
    const app = renderApp('/o/a/p/shelf.desks', world({ products: [DESKS, ROOMS] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Product: Desks. Switch product' }));
    fireEvent.click(screen.getByRole('link', { name: 'Rooms' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.rooms'));
  });
});

describe('the phone bar', () => {
  it('shows four pages, or three and More, which opens the rest and closes with Escape', async () => {
    narrowScreen(true);
    const many = productOut('shelf.desks', 'Desks', {
      pages: ['one', 'two', 'three', 'four', 'five'].map((id) => page(id, `Page ${id}`)),
      home: 'one',
    });
    renderApp('/o/a/p/shelf.desks', world({ products: [many] }));
    const bar = await screen.findByRole('navigation', { name: 'Navigation' });
    await waitFor(() =>
      expect(
        within(bar)
          .getAllByRole('link')
          .map((link) => link.textContent)
          .slice(0, 3),
      ).toEqual(['Page one', 'Page two', 'Page three']),
    );
    const more = within(bar).getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    const sheet = document.getElementById(more.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(sheet.hidden).toBe(false);
    expect(within(sheet).getByRole('link', { name: 'Page four' })).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: 'Page five' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(sheet.hidden).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  it('shows four pages without More when that is all', async () => {
    narrowScreen(true);
    const four = productOut('shelf.desks', 'Desks', {
      pages: ['one', 'two', 'three', 'four'].map((id) => page(id, `Page ${id}`)),
      home: 'one',
    });
    renderApp(
      '/o/a/p/shelf.desks',
      world({ products: [four], workspaces: [workspaceOut('w-shelf.desks', 'D', 'shelf.desks')] }),
    );
    const bar = await screen.findByRole('navigation', { name: 'Navigation' });
    await waitFor(() => expect(within(bar).getAllByRole('link')).toHaveLength(4));
    expect(within(bar).queryByRole('button', { name: 'More' })).toBeNull();
  });
});

describe('a product page', () => {
  it.each([
    ['an unknown page', '/o/a/p/shelf.desks/nothing', world()],
    ['a page the person may not use', '/o/a/p/shelf.desks/manage', world()],
    ['a product switched off', '/o/a/p/shelf.desks', world({ products: [{ ...DESKS, enabled: false }] })],
    ['an unknown product', '/o/a/p/shelf.nothing', world()],
    [
      'a builtin page this version does not ship',
      '/o/a/p/shelf.desks',
      world({ products: [{ ...DESKS, pages: [page('home', 'Home', [], { kind: 'builtin', page: 'nowhere' })] }] }),
    ],
    [
      'an element whose plugin UI did not load',
      '/o/a/p/shelf.desks',
      world({ products: [{ ...DESKS, pages: [page('home', 'Home', [], { kind: 'element', tag: 'x-nothing' })] }] }),
    ],
  ])('is the not-found page for %s', async (_, path, api) => {
    renderApp(path, api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
  });

  it("shows a generic page as its workspace's view, without the switch, titled by the page", async () => {
    renderApp('/o/a/p/shelf.desks/book', world());
    expect(await screen.findByRole('heading', { level: 1, name: 'Book a desk' })).toBeTruthy();
    expect(await screen.findByTestId('list')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Timeline' })).toBeNull();
  });

  it.each(['timeline', 'calendar', 'list'])(
    'shows a generic %s page’s times in its product’s zone, not the person’s, its booking form too',
    async (view) => {
      const desks = { ...DESKS, pages: [page('home', 'Desk board', [], { view })] };
      const session = sessionOut({ user: { ...sessionOut().user, time_zone: 'America/New_York' } });
      renderApp('/o/a/p/shelf.desks', world({ products: [desks], session }));
      await screen.findByTestId(view);
      expect(seen.props[view]?.timeZone).toBe('Europe/Berlin');
      fireEvent.click(screen.getByRole('button', { name: 'New booking' }));
      await screen.findByTestId('form');
      expect(seen.props.form?.timeZone).toBe('Europe/Berlin');
    },
  );

  it('keeps a workspace of the organization’s own in the person’s zone', async () => {
    const session = sessionOut({ user: { ...sessionOut().user, time_zone: 'America/New_York' } });
    renderApp('/o/a/w/w-team?view=calendar', world({ session }));
    await screen.findByTestId('calendar');
    expect(seen.props.calendar?.timeZone).toBe('America/New_York');
  });

  // A phone shows a timeline as the calendar (its agenda), as the workspace page does (M5 spec §11.1).
  it.each([
    ['timeline', 'calendar'],
    ['calendar', 'calendar'],
    ['list', 'list'],
  ])('shows a generic %s page as the %s on a phone', async (view, shown) => {
    narrowScreen(true);
    const desks = { ...DESKS, pages: [page('home', 'Desk board', [], { view })] };
    renderApp('/o/a/p/shelf.desks', world({ products: [desks] }));
    expect(await screen.findByTestId(shown)).toBeTruthy();
    expect(Object.keys(seen.props).filter((name) => name !== 'form')).toEqual([shown]);
  });

  it('opens a built-in product at its own address', async () => {
    const leave = productOut('products.leave', 'Leave');
    const app = renderApp('/o/a/p/products.leave?x=1', world({ products: [leave] }));
    await waitFor(() => expect(app.location()).toBe('/o/a/leave?x=1')); // the query stays
    expect(await screen.findByRole('heading', { level: 1, name: 'Leave home' })).toBeTruthy();
  });
});

describe('the landing', () => {
  it('opens the product used last, else the first', async () => {
    const first = renderApp('/o/a', world({ products: [DESKS, ROOMS] }));
    await waitFor(() => expect(first.location()).toBe('/o/a/p/shelf.desks'));
    first.unmount();
    window.localStorage.setItem('os.product.u-alice.a', 'shelf.rooms');
    const second = renderApp('/o/a', world({ products: [DESKS, ROOMS] }));
    await waitFor(() => expect(second.location()).toBe('/o/a/p/shelf.rooms'));
  });

  it('remembers the product a page opens', async () => {
    renderApp('/o/a/p/shelf.rooms', world({ products: [DESKS, ROOMS] }));
    await screen.findByRole('heading', { level: 1, name: 'Rooms home' });
    await waitFor(() => expect(window.localStorage.getItem('os.product.u-alice.a')).toBe('shelf.rooms'));
  });

  it('is the workspaces list without products', async () => {
    const app = renderApp('/o/a', world({ products: [] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Workspaces' })).toBeTruthy();
    expect(app.location()).toBe('/o/a');
  });
});

describe('the shell waits for the pages each product shows', () => {
  // The products answer late, and the person's permissions in each later still: a page gated by a permission must
  // count before the landing or a workspace's address picks where to go.
  const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const GATED = productOut('a.gated', 'Gated', {
    pages: [page('home', 'Gated home', ['workspace.admin']), page('open', 'Open page')],
  });
  const ALL_GATED = productOut('b.allgated', 'All gated', {
    pages: [page('home', 'Admins only', ['workspace.admin'])],
  });
  const slow = () =>
    world({
      products: [],
      workspaces: [workspaceOut('w-a.gated', 'A', 'a.gated'), workspaceOut('w-b.allgated', 'B', 'b.allgated')],
      held: { 'w-a.gated': ['workspace.admin'], 'w-b.allgated': ['workspace.admin'] },
      more: {
        'GET /api/app/v1/products': async () => {
          await later(30);
          return json([GATED, ALL_GATED]);
        },
        'GET /api/v1/me': async (request) => {
          const workspace = request.query.get('workspace_id');
          if (workspace !== null) await later(30);
          return json({
            user: { id: 'u-alice', display_name: 'Alice', groups: [] },
            tenant_admin: false,
            permissions: workspace === null ? null : ['workspace.admin'],
          });
        },
      },
    });

  it('shows a product whose workspace is past the workspaces the shell reads', async () => {
    // The server names a product's workspace only to those who may view it (M10 spec §2.4).
    renderApp('/o/a/p/shelf.desks', world({ workspaces: [workspaceOut('w-team', 'Team')] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Desk board' })).toBeTruthy();
  });

  it('keeps a remembered product whose pages are all gated', async () => {
    window.localStorage.setItem('os.product.u-alice.a', 'b.allgated');
    const app = renderApp('/o/a', slow());
    expect(await screen.findByRole('heading', { level: 1, name: 'Admins only' })).toBeTruthy();
    expect(app.location()).toBe('/o/a/p/b.allgated');
  });

  it("opens a workspace's product at its gated home page", async () => {
    const app = renderApp('/o/a/w/w-a.gated', slow());
    expect(await screen.findByRole('heading', { level: 1, name: 'Gated home' })).toBeTruthy();
    expect(app.location()).toBe('/o/a/p/a.gated');
  });
});

describe("a product's workspace address", () => {
  it("goes to the product's first page the person sees, keeping the query but the view", async () => {
    const app = renderApp('/o/a/w/w-shelf.desks?view=timeline&date=2026-12-21', world());
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.desks?date=2026-12-21'));
  });

  const PROPOSAL = {
    id: 'p-1',
    workspace_id: 'w-shelf.desks',
    kind: 'cancel',
    draft: null,
    labels: null,
    check: null,
    booking: null,
    created_at: '2026-12-11T10:00:00Z',
    expires_at: '2026-12-18T10:00:00Z',
    link: null,
  };

  it.each(['proposal=p-1', 'book=r-1'])(
    'stays the workspace page when the link opens something (%s)',
    async (query) => {
      const app = renderApp(
        `/o/a/w/w-shelf.desks?${query}`,
        world({ more: { 'GET /api/v1/plugins/ai/proposals/{proposal_id}': () => json(PROPOSAL) } }),
      );
      await screen.findByRole('heading', { level: 1, name: 'shelf.desks' });
      await screen.findByRole('dialog');
      expect(app.location()).toBe(`/o/a/w/w-shelf.desks?${query}`);
    },
  );

  describe('opened by a link and acted on', () => {
    const WORKSPACE = '/o/a/w/w-shelf.desks';
    const CANCELLED = 'The booking is cancelled.';
    const BOOKING = {
      id: 'b-1',
      booking_type_id: 't-1',
      label: 'Desk',
      start: '2027-01-11T09:00:00+01:00',
      end: '2027-01-11T17:00:00+01:00',
      resources: [{ id: 'r-1', name: 'Desk 1' }],
      status: 'approved',
      tentative: false,
      description: null,
      private: false,
    };

    /** The product's world with its proposal to cancel; `products`: the shell's read of them, held back by a test. */
    const linked = (products: Handler = () => json([DESKS])) =>
      world({
        more: {
          'GET /api/app/v1/products': products,
          'GET /api/v1/plugins/ai/proposals/{proposal_id}': () => json({ ...PROPOSAL, booking: BOOKING }),
          'DELETE /api/v1/plugins/ai/proposals/{proposal_id}': () => new Response(null, { status: 204 }),
          'POST /api/v1/bookings/{booking_id}/cancel': () => json({ id: 'b-1', status: 'cancelled' }),
        },
      });
    /** The sidebar names the product's pages once the shell is read. */
    const shellRead = () => screen.findByRole('link', { name: 'Desk board' });

    /** Opens the proposal's link with the shell read, and cancels the booking. */
    async function cancelled() {
      const app = renderApp(`${WORKSPACE}?proposal=p-1`, linked());
      await shellRead();
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel booking' }));
      await waitFor(() => expect(app.visited()).toContain(WORKSPACE)); // the page has dropped the proposal
      return app;
    }

    it('keeps the page and its message when the shell was read before', async () => {
      const app = await cancelled();
      expect(await screen.findByText(CANCELLED)).toBeTruthy();
      expect(app.location()).toBe(WORKSPACE);
    });

    it('keeps the page and its message when the shell is read after', async () => {
      let answer: (response: Response) => void = () => undefined;
      const products = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const app = renderApp(
        `${WORKSPACE}?proposal=p-1`,
        linked(() => products),
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel booking' }));
      await waitFor(() => expect(app.location()).toBe(WORKSPACE));
      expect(await screen.findByText(CANCELLED)).toBeTruthy();
      answer(json([DESKS]));
      await shellRead();
      expect(screen.getByText(CANCELLED)).toBeTruthy();
      expect(app.location()).toBe(WORKSPACE);
    });

    it('keeps the page once the form a resource’s “Book” opened has saved', async () => {
      const app = renderApp(`${WORKSPACE}?book=r-1`, linked());
      await shellRead();
      await screen.findByTestId('form');
      const saved = seen.props.form?.onBookingSaved as (event: CustomEvent) => void;
      saved(new CustomEvent('x', { detail: { booking: {}, created: true } }));
      await waitFor(() => expect(app.visited()).toContain(WORKSPACE));
      expect(screen.getByRole('heading', { level: 1, name: 'shelf.desks' })).toBeTruthy();
      expect(app.location()).toBe(WORKSPACE);
    });

    it('keeps the page when its view is switched then', async () => {
      const app = await cancelled();
      fireEvent.click(await screen.findByRole('button', { name: 'Calendar' }));
      await waitFor(() => expect(app.visited()).toContain(`${WORKSPACE}?view=calendar`));
      expect(await screen.findByTestId('calendar')).toBeTruthy();
      expect(app.location()).toBe(`${WORKSPACE}?view=calendar`);
    });

    it('leaves its message behind when the person goes to another workspace', async () => {
      const app = await cancelled();
      await screen.findByText(CANCELLED);
      app.go('/o/a/w/w-team');
      await screen.findByRole('heading', { level: 1, name: 'Team' });
      expect(screen.queryByText(CANCELLED)).toBeNull();
    });

    it.each([
      ['after another workspace', ['/o/a/w/w-team', WORKSPACE]],
      ['by a link from the page itself', [WORKSPACE]],
    ])('goes to the product’s page on a later visit without such a link, %s', async (_, visits) => {
      const app = await cancelled();
      for (const visit of visits) {
        app.go(visit);
        if (visit !== WORKSPACE) await screen.findByRole('heading', { level: 1, name: 'Team' });
      }
      await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.desks'));
    });
  });

  it('stays the workspace page for a switched-off product', async () => {
    const app = renderApp('/o/a/w/w-shelf.desks', world({ products: [{ ...DESKS, enabled: false }] }));
    await screen.findByRole('heading', { level: 1, name: 'shelf.desks' });
    expect(app.location()).toBe('/o/a/w/w-shelf.desks');
  });
});

describe('Admin → Products', () => {
  const WIZARD: WizardQuestionOut[] = [
    { key: 'name', kind: 'text', label: 'Board name', help: null, default: 'Board', required: true, options: [] },
    { key: 'rows', kind: 'list', label: 'Rows', help: null, default: ['North'], required: false, options: [] },
    { key: 'start', kind: 'month', label: 'Year starts', help: null, default: 1, required: false, options: [] },
  ];

  it('adds a product through its wizard, then opens it', async () => {
    const added: unknown[] = [];
    const state: { products: ProductStateOut[] } = {
      products: [{ ...DESKS, added: false, enabled: null, workspace_id: null }],
    };
    const api = world({
      tenantAdmin: true,
      more: {
        'GET /api/app/v1/products': () => json(state.products),
        'GET /api/app/v1/products/{product_id}/wizard': () => json(WIZARD),
        'POST /api/app/v1/products/{product_id}': (request) => {
          added.push(request.body);
          state.products = [DESKS];
          return json(DESKS, 201);
        },
      },
    });
    const app = renderApp('/o/a/admin/products', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    fireEvent.change(await screen.findByLabelText('Rows'), { target: { value: 'East\n\n West ' } });
    fireEvent.change(screen.getByLabelText('Year starts'), { target: { value: '4' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' }).at(-1) as HTMLElement);
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.desks'));
    expect(added).toEqual([{ answers: { name: 'Board', rows: ['East', 'West'], start: 4 } }]);
  });

  it('switches a product off after asking, and deletes its data once its name is typed', async () => {
    const sent: { method: string; body: unknown }[] = [];
    const api = world({
      tenantAdmin: true,
      more: {
        'PATCH /api/app/v1/products/{product_id}': (request) => {
          sent.push({ method: 'PATCH', body: request.body });
          return json({ ...DESKS, enabled: false });
        },
        'DELETE /api/app/v1/products/{product_id}': () => {
          sent.push({ method: 'DELETE', body: null });
          return new Response(null, { status: 204 });
        },
      },
    });
    renderApp('/o/a/admin/products', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Switch off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, switch off' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', body: { enabled: false } }]));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the product’s data' })); // once the answer shows
    const dialog = await screen.findByRole('dialog');
    const remove = within(dialog).getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Type the product’s name: Desks'), { target: { value: 'Desks' } });
    fireEvent.click(remove);
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'DELETE', body: null }));
  });

  it('is for the organization’s administrators only', async () => {
    renderApp('/o/a/admin/products', world({ workspaceAdmin: true }));
    expect(await screen.findByText("Only the organization's administrators can open this.")).toBeTruthy();
  });

  it('reads a list answer line by line, and leaves out an empty field', () => {
    const data = new FormData();
    data.set('answers.name', '  ');
    data.set('answers.rows', 'a\n\n b \n');
    data.set('answers.start', '12');
    expect(readAnswers(WIZARD, data)).toEqual({ rows: ['a', 'b'], start: 12 });
  });
});

describe('the sample company (M10 spec §8.2)', () => {
  type Sample = {
    id: string | null;
    member: boolean;
    admins: string[];
    may_create: boolean;
    offered: boolean;
    incomplete?: boolean;
  };
  const sampleApi = (sample: Sample, more: Record<string, Handler> = {}) =>
    world({
      tenantAdmin: true,
      more: { 'GET /api/app/v1/sample-organization': () => json({ incomplete: false, ...sample }), ...more },
    });

  it('makes it, reads the session again and opens it', async () => {
    const made = { id: 'o-sample', member: true, admins: [], may_create: true, offered: true, incomplete: false };
    let sessions = 0;
    const api = sampleApi(
      { id: null, member: false, admins: [], may_create: true, offered: true },
      {
        'POST /api/app/v1/sample-organization': () => json(made, 201),
        'GET /api/app/v1/session': () => {
          sessions += 1;
          return json(sessionOut());
        },
      },
    );
    const app = renderApp('/o/a/admin/products', api);
    const panel = await screen.findByRole('region', { name: 'Try it with sample data' });
    await waitFor(() => expect(sessions).toBeGreaterThan(0));
    const before = sessions;
    fireEvent.click(within(panel).getByRole('button', { name: 'Try it with sample data' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-sample'));
    // It opens on Resource planning's Schedule: the product it starts with, while it shows (else the first by id).
    expect(window.localStorage.getItem('os.product.u-alice.o-sample')).toBe('products.planning');
    expect(sessions).toBeGreaterThan(before);
    expect(
      api.requests.find((request) => request.path === '/api/app/v1/sample-organization' && request.method === 'POST')
        ?.body,
    ).toEqual({ language: 'en' });
  });

  it('says when not all of it could be made, and finishes it when asked', async () => {
    const answers = [
      { id: 'o-sample', member: true, admins: [], may_create: true, offered: true, incomplete: true },
      { id: 'o-sample', member: true, admins: [], may_create: true, offered: true, incomplete: false },
    ];
    let posts = 0;
    const api = sampleApi(
      { id: null, member: false, admins: [], may_create: true, offered: true },
      { 'POST /api/app/v1/sample-organization': () => json(answers[posts++], posts === 1 ? 201 : 200) },
    );
    const app = renderApp('/o/a/admin/products', api);
    const panel = await screen.findByRole('region', { name: 'Try it with sample data' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Try it with sample data' }));
    expect(
      await within(panel).findByText('The sample company is there, but not everything in it could be made.'),
    ).toBeTruthy();
    expect(app.location()).toBe('/o/a/admin/products');
    expect(window.localStorage.getItem('os.product.u-alice.o-sample')).toBeNull(); // not opened: nothing to start on
    expect(within(panel).getByRole('link', { name: 'Open the sample company' }).getAttribute('href')).toBe(
      '/o/o-sample',
    );
    fireEvent.click(within(panel).getByRole('button', { name: 'Finish setting it up' }));
    await waitFor(() => expect(app.location()).toBe('/o/o-sample'));
    expect(window.localStorage.getItem('os.product.u-alice.o-sample')).toBe('products.planning');
    expect(posts).toBe(2);
  });

  it('offers its member to finish a sample left incomplete', async () => {
    renderApp(
      '/o/a/admin/products',
      sampleApi({ id: 'o-s', member: true, admins: [], may_create: true, offered: true, incomplete: true }),
    );
    const panel = await screen.findByRole('region', { name: 'Try it with sample data' });
    expect(await within(panel).findByRole('button', { name: 'Finish setting it up' })).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Open the sample company' })).toBeTruthy();
  });

  it('links a member to it, and names its admins to anyone else', async () => {
    const first = renderApp(
      '/o/a/admin/products',
      sampleApi({ id: 'o-s', member: true, admins: [], may_create: true, offered: true }),
    );
    expect((await screen.findByRole('link', { name: 'Open the sample company' })).getAttribute('href')).toBe('/o/o-s');
    first.unmount();
    renderApp(
      '/o/a/admin/products',
      sampleApi({ id: null, member: false, admins: ['Bob', 'Carol'], may_create: true, offered: true }),
    );
    expect(await screen.findByText('The sample company is there already. Ask Bob, Carol to add you.')).toBeTruthy();
  });

  it('is not offered without products, nor to someone who may not create organizations', async () => {
    for (const sample of [
      { id: null, member: false, admins: [], may_create: true, offered: false },
      { id: null, member: false, admins: [], may_create: false, offered: true },
    ]) {
      let answered = false;
      const api = sampleApi(sample, {
        'GET /api/app/v1/sample-organization': () => {
          answered = true;
          return json({ incomplete: false, ...sample });
        },
      });
      const shown = renderApp('/o/a/admin/products', api);
      await screen.findByRole('heading', { level: 1, name: 'Products' });
      await waitFor(() => expect(answered).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole('region', { name: 'Try it with sample data' })).toBeNull();
      shown.unmount();
    }
  });
});

describe('the start page', () => {
  it('asks for the company, then the products, then people, and resumes after a reload', async () => {
    const patched: unknown[] = [];
    const organization = { current: organizationOut() };
    const api = world({
      tenantAdmin: true,
      products: [{ ...DESKS, added: false, enabled: null, workspace_id: null }],
      more: {
        'GET /api/app/v1/organization': () => json(organization.current),
        'PATCH /api/app/v1/organization': (request) => {
          patched.push(request.body);
          organization.current = { ...organization.current, time_zone: 'Europe/Berlin', country: 'DE' };
          return json(organization.current);
        },
        'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }, { code: 'AT' }]),
        'GET /api/v1/holidays/countries/{code}': () =>
          json({ code: 'DE', categories: [], languages: [], regions: [{ code: 'BY', name: 'Bayern' }] }),
      },
    });
    const app = renderApp('/o/a/start', api);
    expect(await screen.findByRole('heading', { level: 2, name: 'Your company' })).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('Country (public holidays)'), { target: { value: 'DE' } });
    fireEvent.change(await screen.findByLabelText('Region'), { target: { value: 'BY' } });
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/start?step=products'));
    expect(patched).toEqual([{ country: 'DE', region: 'BY', time_zone: 'Europe/Berlin', language: 'en' }]);
    expect(await screen.findByRole('heading', { level: 2, name: 'Products' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Add' })).toBeTruthy();
    app.go('/o/a/start?step=products'); // a reload resumes here: the company has its time zone
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'People' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Invite people' }).getAttribute('href')).toBe('/o/a/admin/members');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(app.location()).toBe('/o/a'));
  });

  it('offers importing and adding people right after the company step set People up', async () => {
    let ready = false;
    const organization = { current: organizationOut() };
    const api = world({
      tenantAdmin: true,
      products: [],
      more: {
        'GET /api/app/v1/organization': () => json(organization.current),
        'PATCH /api/app/v1/organization': () => {
          organization.current = { ...organization.current, time_zone: 'Europe/Berlin' };
          ready = true;
          return json(organization.current);
        },
        'GET /api/v1/plugins/products/directory': () => json({ ready, can: ['products.people_write'] }),
        'GET /api/v1/holidays/countries': () => json([{ code: 'DE' }]),
      },
    });
    const app = renderApp('/o/a/start', api);
    fireEvent.change(await screen.findByLabelText('Time zone'), { target: { value: 'Europe/Berlin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/start?step=products'));
    app.go('/o/a/start?step=people');
    expect(await screen.findByRole('link', { name: 'Import a list' })).toBeTruthy();
  });

  it('offers importing, adding and inviting people once People is set up', async () => {
    const api = world({
      tenantAdmin: true,
      products: [],
      more: {
        'GET /api/app/v1/organization': () => json({ ...organizationOut(), time_zone: 'Europe/Berlin' }),
        'GET /api/v1/plugins/products/directory': () => json({ ready: true, can: ['products.people_write'] }),
      },
    });
    renderApp('/o/a/start?step=people', api);
    expect(await screen.findByRole('heading', { level: 2, name: 'People' })).toBeTruthy();
    const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');
    await waitFor(() => expect(href('Import a list')).toBe('/o/a/people/import'));
    expect(href('Add people by hand')).toBe('/o/a/people/new');
    expect(href('Invite people')).toBe('/o/a/people');
  });

  it('waits for whether the person is an organization admin before sending them away', async () => {
    let answer: (() => void) | undefined;
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const api = world({
      tenantAdmin: true,
      more: {
        'GET /api/v1/me': async (request) => {
          const workspace = request.query.get('workspace_id');
          if (workspace === null) await late; // the admin question answers last
          return json({
            user: { id: 'u-alice', display_name: 'Alice', groups: [] },
            tenant_admin: true,
            permissions: workspace === null ? null : [],
          });
        },
        'GET /api/app/v1/organization': () => json(organizationOut()),
        'GET /api/v1/holidays/countries': () => json([]),
      },
    });
    const app = renderApp('/o/a/start', api);
    await waitFor(() => expect(api.requests.some((request) => request.path === '/api/app/v1/products')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(app.location()).toBe('/o/a/start');
    answer?.();
    expect(await screen.findByRole('heading', { level: 2, name: 'Your company' })).toBeTruthy();
    expect(app.location()).toBe('/o/a/start');
  });

  it('shows the checklist on the home page to the organization’s admins until they hide it', async () => {
    renderApp('/o/a/p/shelf.desks', world({ tenantAdmin: true }));
    const list = await screen.findByRole('region', { name: 'Getting started' });
    expect(within(list).getByRole('link', { name: 'Invite people' }).getAttribute('href')).toBe('/o/a/admin/members');
    expect(within(list).getByRole('link', { name: 'Try it with sample data' })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Hide this list' }));
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull();
    expect(window.localStorage.getItem('os.checklist.u-alice.a')).toBe('dismissed');
  });
});
