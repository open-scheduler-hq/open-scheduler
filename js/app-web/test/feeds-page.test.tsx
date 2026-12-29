/**
 * The calendar feeds among the person's settings: what a feed is for, and making one of each calendar the person sees,
 * in a dialog over the list, as "Subscribe" on that calendar's page does.
 */
import { createRegistry, type ViewContext } from '@open-scheduler/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page as onePage, pluginOut, workspaceOut } from './admin';
import { DESK, EQUIPMENT_WORKSPACE, type EquipmentWorld, equipmentWorld, ITEMS } from './equipment';
import { type FakeRequest, type Handler, json, productsMessages, refused } from './fake-api';
import { LEAVE_SPACE, LEAVE_WORKSPACE, type LeaveWorld, leaveWorld } from './leave';
import { PLANNING_WORKSPACE, type PlanningWorld, planningWorld } from './planning';
import { renderApp } from './render';
import { productOut } from './shelf';

const FEEDS = '/o/a/settings/panels/ics.feeds';
const FEED = {
  id: 'f-1',
  name: 'My calendar',
  workspace_ids: [],
  resource_ids: [],
  mine: true,
  details: false,
  last_fetched_at: null,
  created_at: '2026-12-01T10:00:00Z',
};

function world(feeds: unknown[], options: LeaveWorld = {}, more: Record<string, Handler> = {}) {
  return leaveWorld({
    ...options,
    more: {
      'GET /api/v1/plugins': () =>
        json([
          pluginOut('ics', { builtin: true }),
          pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
        ]),
      'GET /api/v1/plugins/ics/feeds': () => json({ items: feeds, next_cursor: null }),
      ...more,
    },
  });
}

/** The list of places, and what each says. */
const placesOf = async (name = 'Make a feed in') => within(await screen.findByRole('list', { name }));
const places = async () => (await placesOf()).getAllByRole('button').map((button) => button.textContent);

describe('the calendar feeds’ page', () => {
  it('says what a feed is for, and what one can be made of', async () => {
    renderApp(FEEDS, world([]));
    // Where to make one stands right under it: not in the toolbar that the library's own text leads to.
    expect(await screen.findByText('No calendar feeds yet.')).toBeTruthy();
    expect(screen.getByText(/another calendar app, such as Google Calendar/)).toBeTruthy();
    expect(await places()).toEqual(['Leave: Team calendar']);
    expect((await placesOf()).queryByRole('link')).toBeNull();
  });

  it('keeps the places beside the feeds there are, and has the workspaces of no product too', async () => {
    const workspaces = () =>
      json({ items: [LEAVE_SPACE, workspaceOut('w-own', 'On call')], next_cursor: null, actions: {} });
    renderApp(FEEDS, world([FEED], {}, { 'GET /api/v1/workspaces': workspaces }));
    expect(await screen.findByText('My calendar')).toBeTruthy();
    expect(await places()).toEqual(['Leave: Team calendar', 'On call']);
  });

  it('has Rooms and My bookings where Equipment & rooms is all there is', async () => {
    const page = (id: string) => ({
      id,
      label: `products.equipment.page.${id}`,
      icon: 'calendar',
      permissions: [],
      delivery: { kind: 'builtin', page: `equipment.${id}` },
    });
    const equipment = productOut('products.equipment', 'products.equipment.name', {
      pages: [page('home'), page('calendar'), page('bookings')],
      home: 'home',
    });
    renderApp(FEEDS, world([], {}, { 'GET /api/app/v1/products': () => json([equipment]) }));
    expect(await places()).toEqual(['Equipment & rooms: Rooms', 'Equipment & rooms: My bookings']);
  });

  it('names no place where there is none', async () => {
    const none = {
      'GET /api/app/v1/products': () => json([]),
      'GET /api/v1/workspaces': () => json({ items: [], next_cursor: null, actions: {} }),
    };
    renderApp(FEEDS, world([], {}, none));
    expect(await screen.findByText(/^No calendar feeds yet/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Make a feed in')).toBeNull());
  });

  it('says it in German', async () => {
    renderApp(FEEDS, world([], { language: 'de' }));
    expect(await screen.findByText('Noch keine Kalender-Feeds.')).toBeTruthy();
    expect(screen.getByText(/^Mit einem Feed zeigt eine andere Kalender-App/)).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Feed anlegen in' })).toBeTruthy();
  });

  it('names a product without its texts by neutral words, never by their codes', async () => {
    const page = { id: 'plan', label: 'shelf.desks.plan', icon: 'grid', permissions: [] };
    const desks = productOut('shelf.desks', 'shelf.desks.name', {
      pages: [{ ...page, delivery: { kind: 'generic', view: 'timeline' } }],
      home: 'plan',
    });
    renderApp(FEEDS, world([], {}, { 'GET /api/app/v1/products': () => json([desks]) }));
    expect(await places()).toEqual(['Product: Page']);
    expect(document.body.textContent).not.toContain('shelf.');
  });
});

describe('making a feed there', () => {
  const PATH = `/v1/plugins/ics/f/${'C'.repeat(43)}.ics`;
  const ADDRESS = `${window.location.origin}/api${PATH}`;
  const TITLE = 'Subscribe in a calendar app';
  const plugins = () =>
    json([
      pluginOut('ics', { builtin: true }),
      pluginOut('open-scheduler-products', { builtin: true, routes: true, messages: productsMessages() }),
    ]);
  const ON_CALL = workspaceOut('w-own', 'On call');

  /** The feeds of a server that keeps them: what it was asked to make, and `hold()`, whose list waits. */
  function feedsServer(first: unknown[] = [FEED], answer?: () => Response) {
    const feeds = [...first];
    const sent: Record<string, unknown>[] = [];
    let held: Promise<void> | null = null;
    const handlers: Record<string, Handler> = {
      'GET /api/v1/plugins': plugins,
      'GET /api/v1/plugins/ics/feeds': async () => {
        const items = [...feeds];
        await held;
        return json({ items, next_cursor: null });
      },
      'POST /api/v1/plugins/ics/feeds': (request: FakeRequest) => {
        const body = request.body as Record<string, unknown>;
        sent.push(body);
        if (answer) return answer();
        const made = { ...FEED, resource_ids: [], ...body, id: `f-new-${sent.length}` };
        feeds.push(made);
        // The server's own idea of its address: behind a proxy, not the one the person reaches it at.
        const reply = json({ ...made, url: `http://inner:8000${PATH}`, path: PATH }, 201);
        return Object.defineProperty(reply, 'url', { value: `${window.location.origin}${request.path}` });
      },
    };
    const hold = () => {
      let release = () => {};
      held = new Promise((resolve) => {
        release = () => {
          held = null;
          resolve();
        };
      });
      return () => release();
    };
    return { handlers, sent, feeds, hold };
  }

  const inEquipment = (server: ReturnType<typeof feedsServer>, options: EquipmentWorld = {}) =>
    equipmentWorld({ ...options, more: { ...server.handlers, ...options.more } });

  const press = async (name: string, list?: string) => {
    const button = (await placesOf(list)).getByRole('button', { name });
    button.focus();
    fireEvent.click(button);
    return button;
  };
  const dialogNamed = async (name: string) => within(await screen.findByRole('dialog', { name }));
  /** The names of the feeds in the list, also under a dialog. */
  const listed = () => [...document.querySelectorAll('.os-ics-feed strong')].map((name) => name.textContent);
  /** What the page says went wrong, also under a dialog. */
  const alerts = () =>
    screen
      .queryAllByRole('alert', { hidden: true })
      .map((alert) => alert.textContent)
      .filter(Boolean);
  const rowOf = (id: string) => document.querySelector(`main [data-row="${id}"]`);

  afterEach(() => vi.restoreAllMocks());

  it('asks in a dialog over the list, shows the address once, and has the feed in the list under it', async () => {
    const server = feedsServer();
    const { location, visited } = renderApp(FEEDS, world([], {}, server.handlers));
    await screen.findByText('My calendar');
    await press('Leave: Team calendar');

    const asked = await dialogNamed(TITLE);
    expect(asked.getByText(/^Calendar apps can show this calendar through a private address\./)).toBeTruthy();
    const name = asked.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(name.value).toBe('Leave');
    expect(asked.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent?.trim())).toEqual([
      'Only my leave',
      'Show details',
    ]);
    expect(listed()).toEqual(['My calendar']); // the page stays
    fireEvent.change(name, { target: { value: 'Team leave' } });
    fireEvent.click(asked.getByRole('button', { name: 'Create' }));

    const shown = await dialogNamed('Your calendar address');
    const address = shown.getByRole('textbox', { name: 'Calendar address' }) as HTMLInputElement;
    expect([address.value, address.readOnly]).toEqual([ADDRESS, true]);
    expect(shown.getByRole('link', { name: 'Open in a calendar app' }).getAttribute('href')).toBe(
      ADDRESS.replace(/^http/, 'webcal'),
    );
    expect(server.sent).toEqual([
      {
        name: 'Team leave',
        workspace_ids: [LEAVE_WORKSPACE],
        mine: true,
        for_me: true,
        details: false,
        locale: 'en',
      },
    ]);
    await waitFor(() => expect(listed()).toEqual(['My calendar', 'Team leave']));
    fireEvent.click(within(document.querySelector('.actions') as HTMLElement).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(rowOf('f-new-1')?.contains(document.activeElement)).toBe(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('The feed “Team leave” was made.').closest('[role="status"]')).toBeTruthy();
    // Shown once: neither the page nor its address has it any more, nor does this browser keep it.
    expect(document.body.innerHTML).not.toContain(PATH);
    expect([...document.querySelectorAll('input')].some((input) => input.value.includes(PATH))).toBe(false);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }])).not.toContain(PATH);
    expect([location(), visited()]).toEqual([FEEDS, [FEEDS]]);
  });

  it('keeps the feeds there are while the list is read again', async () => {
    const server = feedsServer();
    renderApp(FEEDS, world([], {}, server.handlers));
    await screen.findByText('My calendar');
    const release = server.hold();
    await press('Leave: Team calendar');
    fireEvent.click((await dialogNamed(TITLE)).getByRole('button', { name: 'Create' }));
    await dialogNamed('Your calendar address');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await screen.findByText('The feed “Leave” was made.');
    expect(listed()).toEqual(['My calendar']);
    release();
    await waitFor(() => expect(listed()).toEqual(['My calendar', 'Leave']));
    await waitFor(() => expect(rowOf('f-new-1')?.contains(document.activeElement)).toBe(true));
  });

  it('gives the focus back to the button when nothing is made', async () => {
    const server = feedsServer();
    renderApp(FEEDS, world([], {}, server.handlers));
    const button = await press('Leave: Team calendar');
    fireEvent.click((await dialogNamed(TITLE)).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(button);
    expect(server.sent).toEqual([]);
    expect(screen.queryByText(/was made/)).toBeNull();
    // And it asks again.
    await press('Leave: Team calendar');
    expect(await dialogNamed(TITLE)).toBeTruthy();
  });

  it('opens one dialog however often its button, or another place’s, is pressed meanwhile', async () => {
    const server = feedsServer();
    renderApp(FEEDS, world([], {}, server.handlers));
    const places = await placesOf();
    const button = places.getByRole('button', { name: 'Leave: Team calendar' });
    for (const pressed of [button, button, ...places.getAllByRole('button')]) fireEvent.click(pressed);
    await dialogNamed(TITLE);
    await new Promise((resolve) => setTimeout(resolve, 50)); // a second one would come as late as the first
    expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(1);
  });

  it('gives the focus to the line that says so when the list can’t show the feed', async () => {
    const server = feedsServer();
    renderApp(FEEDS, world([], {}, server.handlers));
    await screen.findByText('My calendar');
    await press('Leave: Team calendar');
    fireEvent.click((await dialogNamed(TITLE)).getByRole('button', { name: 'Create' }));
    await dialogNamed('Your calendar address');
    await waitFor(() => expect(listed()).toHaveLength(2));
    rowOf('f-new-1')?.remove();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    const line = (await screen.findByText('The feed “Leave” was made.')).closest('[role="status"]');
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it('says a refusal beside the buttons, and what comes after takes it away', async () => {
    const server = feedsServer([FEED], () => refused(403, 'forbidden'));
    renderApp(FEEDS, world([], {}, server.handlers));
    await screen.findByText('My calendar');
    const button = await press('Leave: Team calendar');
    fireEvent.click((await dialogNamed(TITLE)).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(alerts()).toEqual(['You don’t have permission to do that.']));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(listed()).toEqual(['My calendar']);
    await press('Leave: Team calendar');
    await dialogNamed(TITLE);
    expect(alerts()).toEqual([]);
  });

  it('makes one of a workspace without a product, with what was entered for others for who may', async () => {
    const server = feedsServer();
    const workspaces = () =>
      json({ items: [LEAVE_SPACE, ON_CALL], next_cursor: null, actions: { 'w-own': ['book', 'book_others'] } });
    renderApp(FEEDS, world([], {}, { ...server.handlers, 'GET /api/v1/workspaces': workspaces }));
    await press('On call');
    const asked = await dialogNamed(TITLE);
    expect(asked.getByText(/^Calendar apps can show this workspace’s bookings/)).toBeTruthy();
    expect((asked.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('On call');
    fireEvent.click(asked.getByRole('checkbox', { name: 'Also bookings I entered for others' }));
    fireEvent.click(asked.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(server.sent).toMatchObject([{ name: 'On call', workspace_ids: ['w-own'], mine: true, for_me: false }]),
    );
  });

  it('makes one of the rooms alone where Equipment has them, called like their page', async () => {
    const server = feedsServer();
    renderApp(FEEDS, inEquipment(server));
    await press('Equipment & rooms: Rooms');
    const asked = await dialogNamed(TITLE);
    expect(asked.getByText(/^Calendar apps can show the bookings of these rooms/)).toBeTruthy();
    expect((asked.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Rooms');
    fireEvent.click(asked.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(server.sent).toMatchObject([
        { name: 'Rooms', workspace_ids: [EQUIPMENT_WORKSPACE], resource_ids: ['r-ada'] },
      ]),
    );
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Your calendar address' }), { key: 'Escape' });
    await waitFor(() => expect(rowOf('f-new-1')?.contains(document.activeElement)).toBe(true));
  });

  it('makes one of all that Equipment books, of items added later too, called like the desk’s page', async () => {
    const server = feedsServer();
    renderApp(FEEDS, inEquipment(server, { held: DESK }));
    await press('Equipment & rooms: All bookings');
    const asked = await dialogNamed(TITLE);
    expect(asked.getByText(/^Calendar apps can show the bookings of every item .* items added later too/)).toBeTruthy();
    expect((asked.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('All bookings');
    fireEvent.click(asked.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    // The desk's page is of everyone's bookings, and so is its feed.
    expect(server.sent[0]).toMatchObject({ name: 'All bookings', workspace_ids: [EQUIPMENT_WORKSPACE], mine: false });
    expect(server.sent[0]).not.toHaveProperty('resource_ids');
  });

  it('makes none of rooms that aren’t there: it would hold all that Equipment books', async () => {
    const server = feedsServer();
    const more = { 'GET /api/v1/resources': () => onePage(ITEMS.slice(0, 2)) };
    renderApp(FEEDS, inEquipment(server, { more }));
    const button = await press('Equipment & rooms: Rooms');
    expect((await screen.findByText('There are no meeting rooms yet.')).closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(server.sent).toEqual([]);
  });

  it('says why the rooms can’t be read', async () => {
    const more = { 'GET /api/v1/plugins/products/equipment': () => refused(403, 'forbidden') };
    renderApp(FEEDS, inEquipment(feedsServer(), { more }));
    await press('Equipment & rooms: Rooms');
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('makes one of the person’s own bookings with the dialog of My bookings', async () => {
    const server = feedsServer();
    renderApp(FEEDS, inEquipment(server, { held: DESK }));
    await screen.findByText('My calendar');
    const button = await press('Equipment & rooms: My bookings');
    let asked = await dialogNamed(TITLE);
    expect(asked.getByText(/^Calendar apps can show your own bookings, whoever entered them/)).toBeTruthy();
    expect(asked.getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.click(asked.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(button));

    await press('Equipment & rooms: My bookings');
    asked = await dialogNamed(TITLE);
    fireEvent.click(asked.getByRole('button', { name: 'Create' }));
    const shown = await dialogNamed('Your calendar address');
    expect((shown.getByRole('textbox', { name: 'Calendar address' }) as HTMLInputElement).value).toBe(ADDRESS);
    expect(server.sent).toEqual([
      {
        name: 'My bookings',
        workspace_ids: [EQUIPMENT_WORKSPACE],
        mine: true,
        for_me: true,
        details: true,
        locale: 'en',
      },
    ]);
    await waitFor(() => expect(listed()).toEqual(['My calendar', 'My bookings']));
    const close = shown.getByRole('button', { name: 'Close' });
    fireEvent.pointerDown(close);
    fireEvent.click(close);
    await waitFor(() => expect(rowOf('f-new-1')?.contains(document.activeElement)).toBe(true));
    expect(screen.getByText('The feed “My bookings” was made.')).toBeTruthy();
  });

  describe('of My schedule', () => {
    const inPlanning = (server: ReturnType<typeof feedsServer>, options: PlanningWorld = {}) =>
      planningWorld({ ...options, more: { ...server.handlers, ...options.more } });
    const MINE = 'Resource planning: My schedule';

    it('makes one of the person’s own allocations with the dialog of that page', async () => {
      const server = feedsServer();
      renderApp(FEEDS, inPlanning(server));
      await screen.findByText('My calendar');
      expect(await places()).toEqual(['Resource planning: Schedule', MINE]);
      const other = (await placesOf()).getByRole('button', { name: 'Resource planning: Schedule' });
      await press(MINE);
      const asked = await dialogNamed(TITLE);
      fireEvent.click(other); // under the dialog: it waits until this one is through
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(1);
      expect(asked.getByText(/^Calendar apps can show your own allocations, whoever entered them/)).toBeTruthy();
      expect((asked.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('My schedule');
      fireEvent.click(asked.getByRole('button', { name: 'Create' }));
      await dialogNamed('Your calendar address');
      expect(server.sent).toEqual([
        {
          name: 'My schedule',
          workspace_ids: [PLANNING_WORKSPACE],
          mine: true,
          for_me: true,
          details: true,
          locale: 'en',
        },
      ]);
      await waitFor(() => expect(listed()).toEqual(['My calendar', 'My schedule']));
    });

    it('makes none for an account that is nobody in People: it would stay empty', async () => {
      const server = feedsServer();
      renderApp(FEEDS, inPlanning(server, { own: [] }));
      await screen.findByText('My calendar');
      const button = await press(MINE);
      expect(await screen.findByText('You aren’t in People, so nothing is planned for you here.')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(button);
      // The others can still be pressed.
      await press('Resource planning: Schedule');
      expect(await dialogNamed(TITLE)).toBeTruthy();
      expect(screen.queryByText(/You aren’t in People/)).toBeNull();
    });

    it('says why the plan can’t be read', async () => {
      const server = feedsServer();
      const more = { 'GET /api/v1/plugins/products/planning': () => refused(503, 'unavailable') };
      renderApp(FEEDS, inPlanning(server, { more }));
      await screen.findByText('My calendar');
      await press(MINE);
      await waitFor(() => expect(alerts()).toHaveLength(1));
      expect(screen.queryByRole('dialog')).toBeNull();
      // The others can still be pressed.
      await press('Resource planning: Schedule');
      expect(await dialogNamed(TITLE)).toBeTruthy();
      expect(alerts()).toEqual([]);
    });
  });

  it('says at once that one was made whose dialog was closed before the answer came, and not later', async () => {
    const server = feedsServer();
    const make = server.handlers['POST /api/v1/plugins/ics/feeds'] as Handler;
    let answer = () => {};
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const more: Record<string, Handler> = {
      'POST /api/v1/plugins/ics/feeds': async (request) => {
        await late;
        return make(request);
      },
    };
    renderApp(FEEDS, inEquipment(server, { more }));
    await screen.findByText('My calendar');
    await press('Equipment & rooms: My bookings');
    fireEvent.click((await dialogNamed(TITLE)).getByRole('button', { name: 'Create' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    answer();
    expect(await screen.findByText('The feed “My bookings” was made.')).toBeTruthy();
    await waitFor(() => expect(listed()).toEqual(['My calendar', 'My bookings']));
    const button = await press('Equipment & rooms: My bookings');
    fireEvent.click((await dialogNamed(TITLE)).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(screen.queryByText(/was made/)).toBeNull();
  });

  /** The page with a host's own action in the plugin's place. */
  function withAction(run: (ctx: ViewContext) => void | Promise<void>, server = feedsServer()) {
    const registry = createRegistry();
    renderApp(FEEDS, world([], {}, server.handlers), { plugins: { registry } });
    registry.add('toolbarActions', { id: 'ics.subscribe', plugin: 'host', label: 'Ours', run });
    return { server, registry };
  }

  it('runs a host’s own “Subscribe”, with what a view would give it', async () => {
    const seen: ViewContext[] = [];
    const { server } = withAction(async (ctx) => {
      seen.push(ctx);
      server.feeds.push({ ...FEED, id: 'f-host', name: 'By the host' });
      await ctx.reload();
      ctx.toast('Sent by mail.');
      ctx.toast('It may take a day.', 'warning');
    });
    await screen.findByText('My calendar');
    await press('Leave: Team calendar');
    expect((await screen.findByText('Sent by mail.')).closest('[role="status"]')).toBeTruthy();
    expect(screen.getByText('It may take a day.')).toBeTruthy();
    expect(listed()).toEqual(['My calendar', 'By the host']);
    const [ctx] = seen;
    expect(ctx).toMatchObject({ workspaceId: LEAVE_WORKSPACE, workspace: LEAVE_SPACE, actions: ['book'], range: null });
    expect([ctx?.t('ui.ics.mine'), ctx?.translator.locale]).toEqual(['Only my leave', 'en']);
  });

  it('says that an action failed, and has no place for one that doesn’t show', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { registry } = withAction(() => Promise.reject(new Error('broken')));
    await press('Leave: Team calendar');
    await waitFor(() => expect(alerts()).toEqual(['Something went wrong.']));
    expect(logged.mock.calls).toEqual([[new Error('broken')]]);
    registry.add('toolbarActions', {
      id: 'ics.subscribe',
      plugin: 'host',
      label: 'Ours',
      visible: ({ range }) => range !== null,
      run: () => {},
    });
    await waitFor(() => expect(screen.queryByText('Make a feed in')).toBeNull());
  });

  it('speaks German', async () => {
    const server = feedsServer();
    renderApp(FEEDS, world([], { language: 'de' }, server.handlers));
    await screen.findByText('My calendar');
    const list = await placesOf('Feed anlegen in');
    const button = list.getAllByRole('button')[0] as HTMLElement;
    fireEvent.click(button);
    const asked = await dialogNamed('In einer Kalender-App abonnieren');
    fireEvent.click(asked.getByRole('button', { name: 'Anlegen' }));
    fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Ihre Kalender-Adresse' }), { key: 'Escape' });
    expect(await screen.findByText('Der Feed „Leave“ wurde angelegt.')).toBeTruthy();
    expect(server.sent).toMatchObject([{ locale: 'de' }]);
  });
});
