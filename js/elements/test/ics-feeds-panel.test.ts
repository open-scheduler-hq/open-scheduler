// @vitest-environment happy-dom
import {
  createApiClient,
  createRegistry,
  createTranslator,
  mountSettingsPanel,
  type SettingsPanelContext,
  type SettingsPanelContribution,
} from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { icsUi } from '../src/builtin/ics-ui';
import { API_BASE, from, json } from './view-context';

const FEEDS = `${API_BASE}/v1/plugins/ics/feeds`;
const PATH = `/v1/plugins/ics/f/${'B'.repeat(43)}.ics`;

function feed(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f1',
    owner: 'u1',
    name: 'Lab',
    workspace_ids: ['w1', 'w2'],
    mine: true,
    for_me: true,
    resource_ids: [],
    booking_type_ids: [],
    statuses: [],
    details: false,
    include_private: false,
    locale: 'en',
    last_fetched_at: '2026-12-07T10:00:00Z',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function panelOf(): SettingsPanelContribution {
  const registry = createRegistry();
  registry.use(icsUi);
  const [panel] = registry.list('settingsPanels', new Set(['ics']));
  if (!panel) throw new Error('no ics.feeds');
  return panel;
}

type Serve = (request: Request) => Response | Promise<Response>;

/** The panel mounted in a fresh element over a server answering `serve`; `more`: what else its host gives it. */
function mounted(serve: Serve, more: Partial<SettingsPanelContext> = {}) {
  const requests: Request[] = [];
  const client = createApiClient({
    baseUrl: API_BASE,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request.clone());
      return serve(request);
    },
  });
  const element = document.createElement('section');
  document.body.append(element);
  const registry = createRegistry();
  const cleanup = mountSettingsPanel(registry, panelOf(), element, {
    client,
    translator: createTranslator('en', { timeZone: 'UTC' }),
    locale: 'en',
    ...more,
  });
  return { element, requests, cleanup };
}

/** The usual server: two feeds, two workspaces; `more` answers the rest. */
function server(more: Serve = () => json({}, 404)): Serve {
  return (request) => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/api/v1/plugins/ics/feeds') {
      return json({
        items: [
          feed(),
          feed({
            id: 'f2',
            name: 'Me',
            workspace_ids: ['w1'],
            mine: false,
            for_me: false,
            details: true,
            last_fetched_at: null,
          }),
        ],
        next_cursor: null,
      });
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/workspaces') {
      return json({
        items: [
          { id: 'w1', name: 'Lab' },
          { id: 'w2', name: 'Office' },
        ],
        next_cursor: null,
      });
    }
    return more(request);
  };
}

const rows = (element: HTMLElement) => [...element.querySelectorAll<HTMLElement>('li.os-ics-feed')];

function button(within: HTMLElement, text: string): HTMLButtonElement {
  const found = [...within.querySelectorAll('button')].find((item) => item.textContent === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

let copied: string[];

beforeEach(() => {
  copied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('the calendar feeds panel', () => {
  it('is a panel of the user’s settings that shows when the server has ics', () => {
    const panel = panelOf();
    expect(panel).toMatchObject({
      id: 'ics.feeds',
      plugin: 'ics-ui',
      requires: 'ics',
      scope: 'user',
      title: 'ui.ics.feeds_title',
    });
    const registry = createRegistry();
    registry.use(icsUi);
    expect(registry.list('settingsPanels', new Set())).toEqual([]);
  });

  it('lists the feeds with their workspaces, what they show and when they were fetched', async () => {
    const { element } = mounted(server());
    await vi.waitFor(() => expect(rows(element)).toHaveLength(2));
    const [lab, me] = rows(element) as [HTMLElement, HTMLElement];
    expect(lab.textContent).toContain('Lab');
    expect(lab.textContent).toContain('Lab, Office');
    expect(lab.textContent).toContain('Only my bookings');
    expect(lab.textContent).toContain('Busy or free only');
    expect(lab.textContent).toContain('Dec 7, 2026');
    expect(me.textContent).toContain('With details');
    expect(me.textContent).toContain('Not fetched yet');
  });

  it('makes a new address, shown once, after asking', async () => {
    const view = mounted(
      server((request) =>
        request.method === 'POST' && request.url === `${FEEDS}/f1/rotate`
          ? from(`${FEEDS}/f1/rotate`, json(feed({ url: `${API_BASE}${PATH}`, path: PATH })))
          : json({}, 404),
      ),
    );
    await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
    const lab = rows(view.element)[0] as HTMLElement;
    button(lab, 'New address').click();
    button(lab, 'Make a new address').click();
    await vi.waitFor(() => expect(lab.querySelector('input')?.value).toBe(`${API_BASE}${PATH}`));
    expect(view.requests.some((request) => request.method === 'POST' && request.url === `${FEEDS}/f1/rotate`)).toBe(
      true,
    );
    button(lab, 'Copy').click();
    await vi.waitFor(() => expect(copied).toEqual([`${API_BASE}${PATH}`]));
    view.cleanup();
    const again = mounted(server());
    await vi.waitFor(() => expect(rows(again.element)).toHaveLength(2));
    expect(again.element.querySelector('input')).toBeNull();
  });

  it('deletes a feed after asking, and its row leaves', async () => {
    const view = mounted(
      server((request) =>
        request.method === 'DELETE' && request.url === `${FEEDS}/f2`
          ? new Response(null, { status: 204 })
          : json({}, 404),
      ),
    );
    await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
    const me = rows(view.element)[1] as HTMLElement;
    button(me, 'Delete').click();
    expect(view.requests.some((request) => request.method === 'DELETE')).toBe(false);
    button(me, 'Delete the feed').click();
    await vi.waitFor(() => expect(rows(view.element)).toHaveLength(1));
    expect(view.element.querySelector('[role="status"]')?.textContent).toBe('The feed was deleted.');
  });

  it('shows a refusal in its text', async () => {
    const view = mounted(
      server(() => json({ status: 404, title: '', code: 'not_found', detail: 'gone', params: {} }, 404)),
    );
    await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
    const lab = rows(view.element)[0] as HTMLElement;
    button(lab, 'Delete').click();
    button(lab, 'Delete the feed').click();
    await vi.waitFor(() =>
      expect(lab.querySelector('[role="alert"]')?.textContent).toBe('This item doesn’t exist (any more).'),
    );
  });

  it('separates what a feed shows in its text, so it reads apart without styles', async () => {
    const { element } = mounted(server());
    await vi.waitFor(() => expect(rows(element)).toHaveLength(2));
    const meta = rows(element)[0]?.querySelector('.os-ics-feed-meta');
    expect(meta?.textContent).toBe(
      'Lab, Office · Only my bookings · Busy or free only · Last fetched Dec 7, 2026, 10:00 AM',
    );
  });

  it('names a feed of every workspace the person may see as that, with no empty part', async () => {
    const { element } = mounted((request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/feeds'))
        return json({ items: [feed({ workspace_ids: [], last_fetched_at: null })], next_cursor: null });
      return json({ items: [], next_cursor: null });
    });
    await vi.waitFor(() => expect(rows(element)).toHaveLength(1));
    expect(rows(element)[0]?.querySelector('.os-ics-feed-meta')?.textContent).toBe(
      'Every workspace you can see · Only my bookings · Busy or free only · Not fetched yet',
    );
  });

  it.each([
    ['the person’s own', { mine: true, for_me: true }, 'Only my bookings'],
    ['the person’s own, whatever else it says', { mine: false, for_me: true }, 'Only my bookings'],
    ['those they made for others too', { mine: true, for_me: false }, 'My bookings and those I entered for others'],
    ['everyone’s', { mine: false, for_me: false }, 'Everyone’s bookings'],
  ])('says whose bookings a feed has: %s', async (_, whose, said) => {
    const { element } = mounted((request) =>
      json({ items: request.url.includes('/feeds') ? [feed(whose)] : [], next_cursor: null }),
    );
    await vi.waitFor(() => expect(rows(element)).toHaveLength(1));
    const parts = [...(rows(element)[0]?.querySelectorAll('.os-ics-feed-meta span') ?? [])];
    expect(parts[1]?.textContent).toBe(said);
  });

  describe('says when a feed has certain resources only', () => {
    const NAMES: Record<string, string> = { r1: 'Babbage', r2: 'Curie', r3: 'Hopper', r4: 'Lovelace', r5: 'Noether' };

    /** The first row's facts for a feed of `ids`, and what was asked of the resources. */
    async function facts(ids: readonly string[], resources?: () => Response) {
      const { element, requests } = mounted((request) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/feeds'))
          return json({ items: [feed({ workspace_ids: ['w1'], resource_ids: ids })], next_cursor: null });
        if (url.pathname === '/api/v1/resources') {
          const known = url.searchParams.getAll('id').filter((id) => id in NAMES);
          return resources?.() ?? json({ items: known.map((id) => ({ id, name: NAMES[id] })), next_cursor: null });
        }
        return json({ items: [{ id: 'w1', name: 'Rooms' }], next_cursor: null });
      });
      await vi.waitFor(() => expect(rows(element)).toHaveLength(1));
      const parts = [...(rows(element)[0]?.querySelectorAll('.os-ics-feed-meta span') ?? [])];
      return {
        said: parts.map((part) => part.textContent).slice(0, 3),
        asked: requests
          .map((request) => new URL(request.url))
          .filter((url) => url.pathname === '/api/v1/resources')
          .map((url) => url.searchParams.getAll('id')),
      };
    }

    it('by their names, in the feed’s order', async () => {
      expect(await facts(['r2', 'r1'])).toEqual({
        said: ['Rooms', 'Only Curie, Babbage', 'Only my bookings'],
        asked: [['r2', 'r1']],
      });
    });

    it('by three names and how many more there are, those without a name to show among them', async () => {
      expect((await facts(['r1', 'r2', 'r3', 'r4', 'r5'])).said[1]).toBe('Only Babbage, Curie, Hopper and 2 more');
      expect((await facts(['r1', 'gone'])).said[1]).toBe('Only Babbage and 1 more');
    });

    it('without names when none can be read, and still lists the feed', async () => {
      expect((await facts(['gone'])).said[1]).toBe('Only certain resources');
      const refused = () => json({ status: 403, title: '', code: 'forbidden', detail: 'no', params: {} }, 403);
      expect((await facts(['r1'], refused)).said[1]).toBe('Only certain resources');
    });

    it('and asks for no resources when no feed names any', async () => {
      const { said, asked } = await facts([]);
      expect(said).toEqual(['Rooms', 'Only my bookings', 'Busy or free only']);
      expect(asked).toEqual([]);
    });
  });

  describe('keeps the keyboard in its place', () => {
    const rotating = () =>
      server((request) => {
        if (request.method === 'POST' && request.url === `${FEEDS}/f1/rotate`)
          return from(`${FEEDS}/f1/rotate`, json(feed({ url: `${API_BASE}${PATH}`, path: PATH })));
        if (request.method === 'DELETE') return new Response(null, { status: 204 });
        return json({ status: 404, title: '', code: 'not_found', detail: 'gone', params: {} }, 404);
      });

    it('asks with the confirming button focused, and goes back to its button on Cancel', async () => {
      const view = mounted(rotating());
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
      const lab = rows(view.element)[0] as HTMLElement;
      button(lab, 'New address').click();
      expect(document.activeElement).toBe(button(lab, 'Make a new address'));
      button(lab, 'Cancel').click();
      expect(document.activeElement).toBe(button(lab, 'New address'));
    });

    it('focuses the new address once made', async () => {
      const view = mounted(rotating());
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
      const lab = rows(view.element)[0] as HTMLElement;
      button(lab, 'New address').click();
      button(lab, 'Make a new address').click();
      await vi.waitFor(() => expect(document.activeElement).toBe(lab.querySelector('input')));
    });

    it('goes back to its button when the server refuses', async () => {
      const view = mounted(rotating());
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
      const me = rows(view.element)[1] as HTMLElement;
      button(me, 'New address').click();
      button(me, 'Make a new address').click();
      await vi.waitFor(() => expect(me.querySelector('[role="alert"]')?.textContent).not.toBe(''));
      expect(document.activeElement).toBe(button(me, 'New address'));
    });

    it('moves to the next row once a row is deleted, and to the status after the last', async () => {
      const view = mounted(rotating());
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
      const [lab, me] = rows(view.element) as [HTMLElement, HTMLElement];
      button(lab, 'Delete').click();
      button(lab, 'Delete the feed').click();
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(1));
      expect(document.activeElement).toBe(button(me, 'New address'));
      button(me, 'Delete').click();
      button(me, 'Delete the feed').click();
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(0));
      expect(document.activeElement).toBe(view.element.querySelector('[role="status"]'));
    });
  });

  describe('reads its feeds again when its host says that there are others', () => {
    const NAMES = [{ id: 'w1', name: 'Lab' }];
    const rotated = `${FEEDS}/f1/rotate`;

    /** The panel with one feed, and its host: `again()` says that `feeds` has changed. */
    async function hosted() {
      const feeds = [feed()];
      const readers = new Set<() => unknown>();
      /** Held back, the list answers once `answer` is called. */
      let held: { answer(): void } | null = null;
      const view = mounted(
        async (request) => {
          if (request.method === 'DELETE') return new Response(null, { status: 204 });
          if (request.url === rotated) return from(rotated, json(feed({ url: `${API_BASE}${PATH}`, path: PATH })));
          if (!new URL(request.url).pathname.endsWith('/feeds')) return json({ items: NAMES, next_cursor: null });
          const items = [...feeds];
          const wait = held;
          if (wait) await new Promise<void>((resolve) => Object.assign(wait, { answer: resolve }));
          return json({ items, next_cursor: null });
        },
        {
          onReload: (read) => {
            readers.add(read);
            return () => readers.delete(read);
          },
        },
      );
      await vi.waitFor(() => expect(rows(view.element)).toHaveLength(1));
      const again = () => Promise.all([...readers].map((read) => read()));
      const hold = () => {
        const wait = { answer: () => undefined };
        held = wait;
        return () => {
          held = null;
          wait.answer();
        };
      };
      return { ...view, feeds, readers, again, hold };
    }
    const names = (element: HTMLElement) =>
      rows(element).map((row) => [row.dataset.row, row.querySelector('strong')?.textContent]);

    it('and keeps those there are until it has them', async () => {
      const view = await hosted();
      view.feeds.push(feed({ id: 'f2', name: 'Rooms' }));
      const answer = view.hold();
      const read = view.again();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(names(view.element)).toEqual([['f1', 'Lab']]);
      answer();
      await read; // told once they are there
      expect(names(view.element)).toEqual([
        ['f1', 'Lab'],
        ['f2', 'Rooms'],
      ]);
    });

    it('and shows what it was told of last, whichever answer comes first', async () => {
      const view = await hosted();
      const late = view.hold();
      const first = view.again(); // the list as it is before the next feed
      await vi.waitFor(() => expect(view.requests.filter(({ url }) => url.includes('/feeds'))).toHaveLength(2));
      view.feeds.push(feed({ id: 'f2', name: 'Rooms' }));
      const early = view.hold();
      const second = view.again();
      await vi.waitFor(() => expect(view.requests.filter(({ url }) => url.includes('/feeds'))).toHaveLength(3));
      early();
      await second;
      late();
      await first;
      expect(names(view.element).map(([id]) => id)).toEqual(['f1', 'f2']);
    });

    it('and leaves a new address that it shows: it is shown only once', async () => {
      const view = await hosted();
      const lab = rows(view.element)[0] as HTMLElement;
      button(lab, 'New address').click();
      button(lab, 'Make a new address').click();
      await vi.waitFor(() => expect(lab.querySelector('input')?.value).toBe(`${API_BASE}${PATH}`));
      view.feeds.push(feed({ id: 'f2', name: 'Rooms' }));
      await view.again();
      expect(names(view.element).map(([id]) => id)).toEqual(['f1', 'f2']);
      expect(rows(view.element)[0]?.querySelector('input')?.value).toBe(`${API_BASE}${PATH}`);
    });

    it('and no longer says that one was deleted', async () => {
      const view = await hosted();
      const lab = rows(view.element)[0] as HTMLElement;
      button(lab, 'Delete').click();
      button(lab, 'Delete the feed').click();
      const status = view.element.querySelector('[role="status"]');
      await vi.waitFor(() => expect(status?.textContent).toBe('The feed was deleted.'));
      view.feeds.splice(0, 1, feed({ id: 'f2', name: 'Rooms' }));
      await view.again();
      expect(names(view.element)).toEqual([['f2', 'Rooms']]);
      expect(status?.textContent).toBe('');
    });

    it('until its cleanup', async () => {
      const view = await hosted();
      expect(view.readers.size).toBe(1);
      view.cleanup();
      expect(view.readers.size).toBe(0);
    });
  });

  it('says how feeds are made when there are none', async () => {
    const view = mounted((request) =>
      new URL(request.url).pathname.endsWith('/feeds')
        ? json({ items: [], next_cursor: null })
        : json({ items: [], next_cursor: null }),
    );
    await vi.waitFor(() => expect(view.element.textContent).toContain('Subscribe'));
  });

  it('acts on nothing after its cleanup', async () => {
    const view = mounted(server(() => new Response(null, { status: 204 })));
    await vi.waitFor(() => expect(rows(view.element)).toHaveLength(2));
    const remove = button(rows(view.element)[0] as HTMLElement, 'Delete');
    const count = view.requests.length;
    view.cleanup();
    remove.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.requests).toHaveLength(count);
  });
});
