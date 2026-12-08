// @vitest-environment happy-dom
import {
  createApiClient,
  createRegistry,
  createTranslator,
  mountSettingsPanel,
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

/** The panel mounted in a fresh element over a server answering `serve`. */
function mounted(serve: Serve) {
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
          feed({ id: 'f2', name: 'Me', workspace_ids: ['w1'], mine: false, details: true, last_fetched_at: null }),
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
