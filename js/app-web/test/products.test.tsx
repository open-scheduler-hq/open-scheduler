/**
 * The products in the shell (M10 spec §2.4, §2.5, §8): the sidebar, the switcher, the phone bar, the product pages and
 * their refusals, the landing and the workspace addresses. The wizard and the start page are in wizard.test.tsx,
 * Admin → Products in admin-products.test.tsx.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRegistry } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { productBase, productPagePath } from '../src/products/addresses';
import { ShellProvider, useShell, visiblePages } from '../src/products/shell-data';
import { NARROW_PX } from '../src/shell/narrow';
import { me } from './account';
import { pluginOut } from './admin';
import { mouse } from './controls';
import { type Handler, json } from './fake-api';
import { mediaOf, windowOf } from './pointer';
import { renderApp, renderTree, sessionOut } from './render';
import { DESKS, page, productOut, ROOMS, workspaceOut, world } from './shelf';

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

function narrowScreen(narrow: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    mediaOf((query) => narrow && query.includes(`max-width: ${NARROW_PX - 0.02}px`)),
  );
}

const sidebar = () => screen.findByRole('navigation', { name: 'Navigation' });
/** Long enough for every other read to have answered. */
const others = () => new Promise((resolve) => setTimeout(resolve, 150));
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

  it('says while it is collapsed that the list holds the other workspaces', async () => {
    renderApp('/o/a/p/shelf.desks', world());
    const nav = await sidebar();
    await within(nav).findByRole('link', { name: 'Team' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Collapse sidebar' }));
    expect(within(nav).getByRole('link', { name: 'All other workspaces' }).getAttribute('href')).toBe(
      '/o/a/workspaces',
    );
    expect(within(nav).getByRole('list', { name: 'Other workspaces' })).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button', { name: 'Expand sidebar' }));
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

  it.each(['GET /api/app/v1/products', 'GET /api/v1/plugins/products/directory'])(
    'comes whole, so nothing in it moves: not before %s has answered',
    async (slow) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const late = async () => {
        await held;
        return json(slow.endsWith('directory') ? { ready: true, can: ['people.write'] } : [DESKS]);
      };
      const api = world({ tenantAdmin: true, more: { [slow]: late } });
      renderApp('/o/a/p/shelf.desks', api);
      await waitFor(() => expect(api.requests.some(({ path }) => slow.endsWith(path))).toBe(true));
      await others();
      expect(screen.queryByRole('navigation', { name: 'Navigation' })).toBeNull();
      release();
      const nav = await sidebar();
      const first = linkNames(nav);
      expect(first).toContain('Desk board');
      expect(first).toContain('Products');
      await others();
      expect(linkNames(nav)).toEqual(first);
    },
  );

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

/** The plugin "shelf" as the server lists it, with its texts. */
const shelf = (messages: Record<string, string>) => ({
  name: 'shelf',
  version: '1.0.0',
  builtin: false,
  routes: false,
  permissions: [],
  field_types: [],
  rule_kinds: [],
  field_types_without_settings: [],
  rule_kinds_without_settings: [],
  templates: [],
  messages,
  notice_kinds: [],
  channels: [],
  ui: null,
});

describe('a product’s names', () => {
  const WORDS = { 'shelf.name': 'Desks', 'shelf.board': 'Desk board', 'shelf.other': 'Rooms' };
  const products = [
    productOut('shelf.desks', 'shelf.name', { pages: [page('home', 'shelf.board')] }),
    productOut('shelf.rooms', 'shelf.other'),
  ];

  it.each([
    ['a wide screen', false],
    ['a phone', true],
  ])('are not shown as their messages’ codes while the texts are read, on %s', async (_, narrow) => {
    narrowScreen(narrow);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderApp(
      '/o/a/w/w-team',
      world({
        products,
        more: {
          'GET /api/v1/plugins': async () => {
            await held;
            return json([shelf(WORDS)]);
          },
        },
      }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Team' });
    await new Promise((resolve) => setTimeout(resolve, 150)); // every other read has answered
    expect(document.body.textContent).not.toContain('shelf.');
    release();
    const bar = await sidebar();
    expect(await within(bar).findByRole('link', { name: 'Desk board' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Product: Desks. Switch product' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('shelf.');
  });

  it('name a product’s page once its texts are read, not by their code', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const more = {
      'GET /api/v1/plugins': async () => {
        await held;
        return json([shelf(WORDS)]);
      },
    };
    renderApp('/o/a/p/shelf.desks', world({ products, more }));
    await waitFor(() => expect(screen.getByRole('main').textContent).toContain('Loading'));
    await new Promise((resolve) => setTimeout(resolve, 150)); // every other read has answered
    expect(document.body.textContent).not.toContain('shelf.');
    expect(document.title).not.toContain('shelf.');
    release();
    expect(await screen.findByRole('heading', { level: 1, name: 'Desk board' })).toBeTruthy();
    await waitFor(() => expect(document.title).toContain('Desk board'));
  });

  it('are neutral words when the texts can’t be read, and never the codes', async () => {
    const more = { 'GET /api/v1/plugins': () => json({}, 500) };
    renderApp('/o/a/p/shelf.desks', world({ products, more }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page' })).toBeTruthy();
    await waitFor(() => expect(document.title).toMatch(/^Page/));
    expect(within(await sidebar()).getByRole('link', { name: 'Page' })).toBeTruthy();
    expect(within(await sidebar()).getByRole('heading', { level: 2, name: 'Product' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('shelf.');
    expect(document.title).not.toContain('shelf.');
  });

  it('are the app’s own for its built-in products when the texts can’t be read', async () => {
    const leave = productOut('products.leave', 'products.leave.name', {
      pages: [page('home', 'products.leave.page.home'), page('calendar', 'products.leave.page.calendar')],
    });
    const more = { 'GET /api/v1/plugins': () => json({}, 500) };
    renderApp('/o/a/w/w-team', world({ products: [leave], more }));
    const nav = await sidebar();
    expect(await within(nav).findByRole('link', { name: 'My leave' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Team calendar' })).toBeTruthy();
    expect(within(nav).getByRole('heading', { level: 2, name: 'Leave' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('products.');
  });

  it('say once that they couldn’t be read, and “Try again” reads them', async () => {
    let fails = true;
    const more = {
      'GET /api/v1/plugins': () => (fails ? json({}, 500) : json([shelf(WORDS)])),
    };
    renderApp('/o/a/w/w-team', world({ products, more }));
    const failure = 'Some names and settings couldn’t be loaded.';
    expect(await screen.findByText(failure)).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await within(await sidebar()).findByRole('link', { name: 'Desk board' })).toBeTruthy();
    expect(screen.queryByText(failure)).toBeNull();
    // The button that had the focus is gone: the page's heading takes it, not the window.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('go on being missing, by the notice, while another page reads them again', async () => {
    const failure = 'Some names and settings couldn’t be loaded.';
    let again = false;
    let reads = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const more = {
      'GET /api/v1/plugins': async () => {
        if (!again) return json({}, 500);
        reads += 1;
        await held;
        return json([shelf(WORDS)]);
      },
    };
    const app = renderApp('/o/a/w/w-team', world({ tenantAdmin: true, products, more }));
    expect(await screen.findByText(failure)).toBeTruthy();
    again = true;
    app.go('/o/a/admin/plugins');
    await waitFor(() => expect(reads).toBeGreaterThan(0));
    expect(screen.getByText(failure)).toBeTruthy();
    release();
    expect(await within(await sidebar()).findByRole('link', { name: 'Desk board' })).toBeTruthy();
    expect(screen.queryByText(failure)).toBeNull();
  });

  it('leave the page’s own word about it alone, where a page has one', async () => {
    const more = { 'GET /api/v1/plugins': () => json({}, 500) };
    renderApp('/o/a/admin/data', world({ tenantAdmin: true, products, more }));
    expect(await screen.findByText('The plugins’ settings couldn’t be loaded.')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1));
    expect(screen.queryByText('Some names and settings couldn’t be loaded.')).toBeNull();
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
    const menu = within(await screen.findByRole('menu', { name: 'Product: Desks. Switch product' }));
    expect(menu.getByRole('menuitem', { name: 'Desks' }).getAttribute('aria-current')).toBe('true');
    expect(menu.getByRole('menuitem', { name: 'Rooms' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(menu.getByRole('menuitem', { name: 'Rooms' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.rooms'));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // The new page's heading has the focus, not the button the menu came from.
    const heading = await screen.findByRole('heading', { level: 1, name: 'Rooms home' });
    expect(document.activeElement).toBe(heading);
  });

  it('switches with a mouse, and closes on a press beside it', async () => {
    mouse();
    const app = renderApp('/o/a/p/shelf.desks', world({ products: [DESKS, ROOMS] }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Product: Desks. Switch product' }));
    const menu = await screen.findByRole('menu');
    const beside = menu.closest('[data-floating]')?.firstElementChild;
    if (!beside) throw new Error('no ground beside the menu');
    await user.click(beside);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(app.location()).toBe('/o/a/p/shelf.desks');
    await user.click(screen.getByRole('button', { name: 'Product: Desks. Switch product' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rooms' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.rooms'));
  });

  it('is in a phone’s header too', async () => {
    narrowScreen(true);
    renderApp('/o/a/p/shelf.desks', world({ products: [DESKS, ROOMS] }));
    const header = within(await screen.findByRole('banner'));
    expect(await header.findByRole('button', { name: 'Product: Desks. Switch product' })).toBeTruthy();
  });

  it('gives way to the product’s name on a phone with one product', async () => {
    narrowScreen(true);
    renderApp('/o/a/p/shelf.desks', world());
    const header = within(await screen.findByRole('banner'));
    expect(await header.findByText('Desks')).toBeTruthy();
    expect(header.queryByRole('button', { name: /Switch product/ })).toBeNull();
  });
});

describe('the phone bar', () => {
  const MANY = productOut('shelf.desks', 'Desks', {
    pages: ['one', 'two', 'three', 'four', 'five'].map((id) => page(id, `Page ${id}`)),
    home: 'one',
  });
  const navigation = () => screen.findByRole('navigation', { name: 'Navigation' });

  it('shows four pages, or three and More, which opens the rest and closes with Escape', async () => {
    narrowScreen(true);
    renderApp('/o/a/p/shelf.desks', world({ products: [MANY] }));
    const bar = await navigation();
    await waitFor(() =>
      expect(
        within(bar)
          .getAllByRole('link')
          .map((link) => link.textContent),
      ).toEqual(['Page one', 'Page two', 'Page three']),
    );
    await screen.findByRole('heading', { level: 1 }); // it takes the focus once drawn
    const more = within(bar).getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(within(sheet).getByRole('link', { name: 'Page four' })).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: 'Page five' })).toBeTruthy();
    // The rest of the navigation, for a screen reader: the bar is out of reach meanwhile.
    expect(await navigation()).toBe(within(sheet).getByRole('navigation'));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });

  it('marks More on the list of the other workspaces, which it leads to', async () => {
    narrowScreen(true);
    const marked = async () =>
      (await within(await navigation()).findByRole('button', { name: 'More' })).classList.contains('Mui-selected');
    const first = renderApp('/o/a/workspaces', world({ products: [MANY] }));
    expect(await marked()).toBe(true);
    first.unmount();
    renderApp('/o/a/p/shelf.desks', world({ products: [MANY] }));
    expect(await marked()).toBe(false);
  });

  it('closes More on a choice, whose page takes the focus', async () => {
    narrowScreen(true);
    const app = renderApp('/o/a/p/shelf.desks', world({ products: [MANY] }));
    fireEvent.click(await within(await navigation()).findByRole('button', { name: 'More' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('link', { name: 'Page five' }));
    await waitFor(() => expect(app.location()).toBe('/o/a/p/shelf.desks/five'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(await screen.findByRole('heading', { level: 1, name: 'Page five' }));
  });

  it('names its pages only once it knows them all: a finger on its way to More would meet another page', async () => {
    narrowScreen(true);
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const api = world({
      products: [MANY],
      more: {
        'GET /api/v1/me': async (request) => {
          const workspace = request.query.get('workspace_id');
          if (workspace !== null) await held; // what the person may do in the product
          const user = { id: 'u-alice', display_name: 'Alice', groups: [] };
          return json({ user, tenant_admin: false, permissions: workspace === null ? null : [] });
        },
      },
    });
    renderApp('/o/a/p/shelf.desks', api);
    await waitFor(() => expect(api.requests.some((request) => request.query.get('workspace_id') !== null)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    answer();
    const bar = await navigation();
    expect(within(bar).getAllByRole('link')).toHaveLength(3);
    expect(within(bar).getByRole('button', { name: 'More' })).toBeTruthy();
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

describe('the phone bar in a text twice as large', () => {
  const shelf = (...ids: string[]) =>
    productOut('shelf.desks', 'Desks', { pages: ids.map((id) => page(id, `Page ${id}`)), home: ids[0] ?? 'one' });
  const entries = async () => {
    const bar = await screen.findByRole('navigation', { name: 'Navigation' });
    await within(bar).findAllByRole('link');
    return [...bar.querySelectorAll('.MuiBottomNavigationAction-label')].map((name) => name.textContent);
  };

  it.each([
    [390, 16, ['Page one', 'Page two', 'Page three', 'More']],
    [390, 32, ['Page one', 'Page two', 'More']],
    [320, 16, ['Page one', 'Page two', 'Page three', 'More']], // the narrowest phone, at the usual size
    [320, 20, ['Page one', 'Page two', 'More']],
  ])('%i px wide with text of %i px, has %j', async (width, text, names) => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf(windowOf(width, text)));
    renderApp('/o/a/p/shelf.desks', world({ products: [shelf('one', 'two', 'three', 'four', 'five')] }));
    expect(await entries()).toEqual(names);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'More' }));
    const under = ['one', 'two', 'three', 'four', 'five'].filter((id) => !names.includes(`Page ${id}`));
    for (const id of under) expect(sheet.getByRole('link', { name: `Page ${id}` })).toBeTruthy();
  });

  it('counts More among its three entries, and leaves it out where three pages are all there is', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(mediaOf(windowOf(390, 32)));
    const three = shelf('one', 'two', 'three');
    const first = renderApp('/o/a/p/shelf.desks', world({ products: [three] }));
    expect(await entries()).toEqual(['Page one', 'Page two', 'More']); // other workspaces are under it
    first.unmount();
    const alone = { products: [three], workspaces: [workspaceOut('w-shelf.desks', 'D', 'shelf.desks')] };
    renderApp('/o/a/p/shelf.desks', world(alone));
    expect(await entries()).toEqual(['Page one', 'Page two', 'Page three']);
  });
});

/** Writes down at each drawing whether the shell is settled; undefined: there is none. */
function Settled(props: { seen: (boolean | undefined)[] }) {
  props.seen.push(useShell()?.settled);
  return null;
}

/** The shell of organization a, which a button takes away and brings back. */
function InOrOut(props: { seen: (boolean | undefined)[] }) {
  const [organization, setOrganization] = useState<string | null>('a');
  return (
    <ShellProvider organization={organization}>
      <button type="button" onClick={() => setOrganization((before) => (before === null ? 'a' : null))}>
        in or out
      </button>
      <Settled seen={props.seen} />
    </ShellProvider>
  );
}

describe('the account’s pages, in an organization', () => {
  const sections = () => screen.findByRole('navigation', { name: 'Settings' });

  it('keep the sidebar and the product while one goes through the account’s menu, and read nothing again', async () => {
    const api = world();
    renderApp('/o/a/p/shelf.desks/book', api);
    const nav = await sidebar();
    await waitFor(() => expect(linkNames(nav)).toEqual(['Desk board', 'Book a desk', 'Other workspaces', 'Team']));
    fireEvent.click(await screen.findByRole('button', { name: 'Alice' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Account settings' }));
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    expect(await sidebar()).toBe(nav); // the same one: it was never taken away
    expect(linkNames(nav)).toEqual(['Desk board', 'Book a desk', 'Other workspaces', 'Team']);
    fireEvent.click(within(await sections()).getByRole('link', { name: 'Notifications' }));
    await screen.findByRole('heading', { level: 1, name: 'Notifications' });
    expect(await sidebar()).toBe(nav);
    fireEvent.click(within(await sections()).getByRole('link', { name: 'Sessions' }));
    await screen.findByRole('heading', { level: 1, name: 'Sessions' });
    expect(await sidebar()).toBe(nav);
    expect(api.requests.filter(({ path }) => path === '/api/app/v1/products')).toHaveLength(1);
  });

  it('are those of the session’s organization when one opens them by their address', async () => {
    renderApp('/settings/profile', world());
    const nav = await sidebar();
    await waitFor(() => expect(linkNames(nav)).toEqual(['Desk board', 'Book a desk', 'Other workspaces', 'Team']));
    expect(within(nav).queryByRole('link', { current: 'page' })).toBeNull();
  });

  it('have the bar at the bottom of a phone', async () => {
    narrowScreen(true);
    renderApp('/settings/profile', world());
    const bar = await screen.findByRole('navigation', { name: 'Navigation' });
    await waitFor(() => expect(linkNames(bar)).toEqual(['Desk board', 'Book a desk']));
  });

  it('have the header alone until the second factor the organization wants is set up', async () => {
    const api = world({ session: sessionOut({ second_factor_required: true }) });
    renderApp('/settings/profile', api);
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    await others();
    expect(screen.queryByRole('navigation', { name: 'Navigation' })).toBeNull();
    expect(api.requests.some(({ path }) => path === '/api/app/v1/products')).toBe(false);
  });

  it('never show what was read before, once the organization is there again', async () => {
    const seen: (boolean | undefined)[] = [];
    renderTree('/', world(), <InOrOut seen={seen} />);
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'in or out' }));
    expect(seen.at(-1)).toBeUndefined();
    seen.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'in or out' }));
    expect(seen[0]).toBe(false);
  });

  it('get the sidebar once it is, and still show the recovery codes, which show only once', async () => {
    let on = false;
    const api = world({
      more: {
        'GET /api/app/v1/session': () => json(sessionOut({ second_factor_required: !on, totp: on })),
        'GET /api/app/v1/me': () => json(me({ totp: on })),
        'POST /api/app/v1/me/totp': () => json({ secret: 'JBSWY3DP', uri: 'otpauth://totp/x', qr_svg: '<svg/>' }),
        'POST /api/app/v1/me/totp/confirm': () => {
          on = true;
          return json({ recovery_codes: ['aaaa-bbbb', 'cccc-dddd'] });
        },
      },
    });
    renderApp('/settings/second-factor', api);
    fireEvent.click(await screen.findByRole('button', { name: 'Set up' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '112233' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    const nav = await sidebar(); // the session has said that nothing is missing any more
    await waitFor(() => expect(linkNames(nav)).toContain('Desk board'));
    expect(within(screen.getByRole('list', { name: 'Recovery codes' })).getByText('aaaa-bbbb')).toBeTruthy();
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

  describe('of a plugin’s own, whose plugins couldn’t be read', () => {
    const FAILURE = 'This page comes with a plugin, and the plugins couldn’t be loaded.';
    const SHELF = pluginOut('shelf', { ui: '/v1/plugins/shelf/ui.js?v=0123456789abcdef' });

    /** Opens the page drawn by `tag`; the plugin's script has `defines`. The plugins can't be read until `mend`. */
    function open(tag: string, defines = tag) {
      let mended = false;
      const products = [{ ...DESKS, pages: [page('home', 'Board', [], { kind: 'element', tag })] }];
      const plugins = () => (mended ? json([SHELF]) : json({}, 503));
      const importModule = async () => {
        const register = () => customElements.define(defines, class extends HTMLElement {});
        return { default: { name: 'shelf', register } };
      };
      renderApp('/o/a/p/shelf.desks', world({ products, more: { 'GET /api/v1/plugins': plugins } }), {
        plugins: { registry: createRegistry(), importModule },
      });
      return () => {
        mended = true;
      };
    }

    it('says so, not that there is no such page, and “Try again” opens it', async () => {
      const tag = 'x-board';
      const mend = open(tag);
      expect(await screen.findByText(FAILURE)).toBeTruthy();
      expect(screen.queryByText('Page not found')).toBeNull();
      expect(screen.queryByText('Some names and settings couldn’t be loaded.')).toBeNull(); // said once
      expect(document.querySelector(tag)).toBeNull();
      mend();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(document.querySelector(`main ${tag}`)).not.toBeNull());
      expect(screen.queryByText(FAILURE)).toBeNull();
      // The button that had the focus is gone: the page's heading takes it, not the window.
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Board' }));
    });

    it('says that there is no such page once they are read and none has it', async () => {
      const mend = open('x-nothing', 'x-something-else');
      expect(await screen.findByText(FAILURE)).toBeTruthy();
      mend();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
      expect(screen.queryByText(FAILURE)).toBeNull();
    });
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
      await screen.findByRole('dialog');
      // `hidden`: behind the dialog the page is out of reach.
      await screen.findByRole('heading', { level: 1, name: 'shelf.desks', hidden: true });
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
    /** The sidebar names the product's pages once the shell is read (`hidden`: a dialog may be open before it). */
    const shellRead = () => screen.findByRole('link', { name: 'Desk board', hidden: true });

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

  it.each([
    ['a desktop', false],
    ['a phone', true],
  ])('names its own product in the header and the navigation on %s, not the one used last', async (_, narrow) => {
    narrowScreen(narrow);
    const both = () => world({ products: [DESKS, ROOMS] });
    const before = renderApp('/o/a/p/shelf.desks', both());
    await screen.findByRole('heading', { level: 1, name: 'Desk board' }); // remembered as the one used last
    before.unmount();
    renderApp('/o/a/w/w-shelf.rooms?book=r-1', both());
    // `hidden`: the booking form the link opens is over them.
    await screen.findByRole('button', { name: 'Product: Rooms. Switch product', hidden: true });
    expect(await screen.findByRole('link', { name: 'Rooms home', hidden: true })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Desk board', hidden: true })).toBeNull();
  });

  it('is remembered as the product used last, once a link opened its workspace', async () => {
    const app = renderApp('/o/a/w/w-shelf.rooms?book=r-1', world({ products: [DESKS, ROOMS] }));
    await screen.findByRole('button', { name: 'Product: Rooms. Switch product', hidden: true });
    app.go('/o/a/w/w-team');
    await screen.findByRole('heading', { level: 1, name: 'Team' });
    expect(await screen.findByRole('button', { name: 'Product: Rooms. Switch product' })).toBeTruthy();
  });

  it('leaves the product used last in the header on a workspace of the organization’s own', async () => {
    const both = () => world({ products: [DESKS, ROOMS] });
    const before = renderApp('/o/a/p/shelf.rooms', both());
    await screen.findByRole('heading', { level: 1, name: 'Rooms home' });
    before.unmount();
    renderApp('/o/a/w/w-team', both());
    await screen.findByRole('heading', { level: 1, name: 'Team' });
    expect(await screen.findByRole('button', { name: 'Product: Rooms. Switch product' })).toBeTruthy();
  });

  it('stays the workspace page for a switched-off product', async () => {
    const app = renderApp('/o/a/w/w-shelf.desks', world({ products: [{ ...DESKS, enabled: false }] }));
    await screen.findByRole('heading', { level: 1, name: 'shelf.desks' });
    expect(app.location()).toBe('/o/a/w/w-shelf.desks');
  });
});
