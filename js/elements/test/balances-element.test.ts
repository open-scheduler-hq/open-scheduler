// @vitest-environment happy-dom
import { createRegistry } from '@open-scheduler/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OsBalances, REFRESH_MS } from '../src/os-balances';
import { themeSheet } from '../src/theme';

const BASE = 'https://api.example';
const WS = 'ws-1';
const ALICE = 'res-alice';

const quota = {
  id: 'q-leave',
  workspace_id: WS,
  name: 'Annual leave',
  booking_type_ids: ['bt'],
  unit: 'days',
  per: 'resource',
  period: 'year',
  allowance: 30,
};
const balance = {
  subject: ALICE,
  period_start: '2028-01-01',
  period_end: '2028-12-31',
  allowance: 13,
  allowance_full: 30,
  granted: 4,
  deducted: 0,
  used: 2,
  requested: 1,
  remaining: 14,
  expiring: [{ amount: 4, on: '2028-03-31' }],
};

if (!customElements.get('os-balances')) customElements.define('os-balances', OsBalances);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface Server {
  quotas: unknown[];
  reads: number;
  /** The quotas whose balance was asked for, in order; those in `refused` answer 403. */
  asked: string[];
  refused: string[];
  /** Balances answer 500. */
  broken?: boolean;
  streams: Request[];
  /** The reader's groups, and the names the host gives. */
  groups?: string[];
  names?: Record<string, string>;
  push?: (text: string) => void;
}

function serve(server: Server) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === '/v1/quotas') {
      server.reads += 1;
      return json({ items: server.quotas });
    }
    const asked = /^\/v1\/quotas\/([^/]+)\/balances$/.exec(path)?.[1];
    if (asked) {
      server.asked.push(asked);
      if (server.broken) return json({ status: 500, title: 'Internal Server Error', code: 'internal' }, 500);
      if (server.refused.includes(asked)) return json({ status: 403, title: 'Forbidden', code: 'forbidden' }, 403);
      const subject = new URL(request.url).searchParams.get('subject') ?? '';
      if (server.groups?.includes(subject)) {
        return json({ items: [{ ...balance, subject, subject_name: server.names?.[subject] ?? null }] });
      }
      return json({ items: [balance] });
    }
    if (path === '/v1/me') {
      return json({ user: { id: 'u-alice', display_name: 'Alice', groups: server.groups ?? [] }, tenant_admin: false });
    }
    if (path === `/v1/workspaces/${WS}/bridge-days`) return json({ items: [] });
    if (path === `/v1/workspaces/${WS}/stream`) {
      server.streams.push(request);
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          server.push = (text) => controller.enqueue(encoder.encode(text));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return json({ status: 404, title: 'Not Found', code: 'not_found' }, 404);
  };
}

async function settle(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function make(attributes: Record<string, string>): OsBalances {
  const made = document.createElement('os-balances');
  for (const [name, value] of Object.entries({ 'api-base': BASE, workspace: WS, resource: ALICE, ...attributes })) {
    made.setAttribute(name, value);
  }
  document.body.append(made);
  return made;
}

function text(element: OsBalances): string {
  return element.shadowRoot?.textContent?.replace(/\s+/g, ' ') ?? '';
}

describe('<os-balances>', () => {
  let server: Server;

  beforeEach(() => {
    server = { quotas: [quota], reads: 0, asked: [], refused: [], streams: [] };
    vi.stubGlobal('fetch', serve(server));
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('shows a balance in English: left, the pro-rated allowance of the full one, and what expires when', async () => {
    const balances = make({ live: 'off', date: '2028-02-01' });
    await settle();
    const shown = text(balances);
    expect(shown).toContain('Annual leave');
    expect(shown).toContain('14 days left');
    expect(shown).toContain('Allowance: 13 days of 30 days');
    expect(shown).toContain('Added: 4 days');
    // Side by side they add up to what the bookings take: the requested day isn't in "Used" as well.
    expect(shown).toContain('Used: 1 day');
    expect(shown).toContain('Requested: 1 day');
    expect(shown).toContain('4 days expire on Mar 31, 2028');
    expect(balances.hidden).toBe(false);
  });

  it('names the group of a quota per group beside the quota, or gives its id', async () => {
    server.quotas = [{ ...quota, id: 'q-lab', name: 'Instrument hours', per: 'group', group_ids: ['lab-a', 'lab-b'] }];
    server.groups = ['lab-a', 'lab-b'];
    server.names = { 'lab-a': 'Lab A' };
    const titles = [...(make({}).shadowRoot?.querySelectorAll('.osb-row h3') ?? [])];
    expect(titles).toEqual([]);
    await settle();
    const shown = document.querySelector('os-balances')?.shadowRoot?.querySelectorAll('.osb-row h3') ?? [];
    expect([...shown].map((title) => title.textContent)).toEqual([
      'Instrument hours · Lab A',
      'Instrument hours · lab-b',
    ]);
  });

  it('speaks German', async () => {
    const balances = make({ live: 'off', locale: 'de' });
    await settle();
    const shown = text(balances);
    expect(shown).toContain('14 Tage übrig');
    expect(shown).toContain('Anspruch: 13 Tage von 30 Tage');
    expect(shown).toContain('4 Tage verfallen am 31.03.2028');
  });

  it('takes a host’s wording from its registry, also when that changes', async () => {
    const registry = createRegistry();
    const words = (left: string) => ({ id: 'x', plugin: 'host', locale: 'en', entries: { 'ui.balances.left': left } });
    registry.add('messages', words('{amount} to go'));
    const balances = make({ live: 'off' });
    balances.registry = registry;
    await settle();
    expect(text(balances)).toContain('14 days to go');
    registry.add('messages', words('{amount} open'));
    await settle();
    expect(text(balances)).toContain('14 days open');
    balances.registry = null;
    await settle();
    expect(text(balances)).toContain('14 days left');
  });

  it('hides itself without quotas', async () => {
    server.quotas = [];
    const balances = make({ live: 'off' });
    await settle();
    expect(balances.hidden).toBe(true);
  });

  describe('with many quotas', () => {
    const budgets = Array.from({ length: 60 }, (_, n) => ({
      ...quota,
      id: `q-budget-${n}`,
      name: `Budget ${n}`,
      per: 'workspace',
    }));
    const names = (balances: OsBalances) =>
      [...(balances.shadowRoot?.querySelectorAll('.osb-row h3') ?? [])].map((h) => h.textContent);
    const toggle = (balances: OsBalances) => balances.shadowRoot?.querySelector<HTMLButtonElement>('.osb-toggle');

    beforeEach(() => {
      server.quotas = [...budgets, quota];
    });

    it('shows and reads the first four, the person’s own before the workspace’s', async () => {
      const balances = make({ live: 'off' });
      await settle();
      expect(names(balances)).toEqual(['Annual leave', 'Budget 0', 'Budget 1', 'Budget 2']);
      expect(server.asked).toHaveLength(5); // one more, to know whether there are more
      expect(toggle(balances)?.textContent).toBe('Show all');
    });

    it('shows all and fewer again, keeping the focus on the button', async () => {
      const balances = make({ live: 'off' });
      await settle();
      toggle(balances)?.focus();
      toggle(balances)?.click();
      toggle(balances)?.click(); // while it reads: nothing more
      expect(toggle(balances)?.getAttribute('aria-busy')).toBe('true');
      await settle();
      expect(toggle(balances)?.hasAttribute('aria-busy')).toBe(false);
      expect(names(balances)).toHaveLength(61);
      expect(toggle(balances)?.textContent).toBe('Show fewer');
      expect(balances.shadowRoot?.activeElement).toBe(toggle(balances));
      toggle(balances)?.click();
      await settle();
      expect(names(balances)).toHaveLength(4);
    });

    it('starts with the first few again for another person', async () => {
      const balances = make({ live: 'off' });
      await settle();
      toggle(balances)?.click();
      await settle();
      balances.setAttribute('resource', 'res-bob');
      await settle();
      expect(names(balances)).toHaveLength(4);
    });

    it('takes the limit it is given', async () => {
      const balances = make({ live: 'off', limit: '2' });
      await settle();
      expect(names(balances)).toEqual(['Annual leave', 'Budget 0']);
    });

    it('reads on past the ones the reader may not see', async () => {
      server.refused = budgets.slice(0, 10).map((budget) => budget.id);
      const balances = make({ live: 'off' });
      await settle();
      expect(names(balances)).toEqual(['Annual leave', 'Budget 10', 'Budget 11', 'Budget 12']);
    });

    it('has no button when the reader may not see the rest', async () => {
      server.quotas = budgets.slice(0, 6);
      server.refused = ['q-budget-4', 'q-budget-5'];
      const balances = make({ live: 'off' });
      await settle();
      expect(names(balances)).toHaveLength(4);
      expect(toggle(balances)).toBeNull();
    });

    it('keeps the cards and the button when showing all fails', async () => {
      const balances = make({ live: 'off' });
      const errors: Event[] = [];
      balances.addEventListener('os-error', (event) => errors.push(event));
      await settle();
      server.broken = true;
      toggle(balances)?.click();
      await settle();
      expect(errors).toHaveLength(1);
      expect(names(balances)).toHaveLength(4);
      expect(toggle(balances)?.textContent).toBe('Show all');
      server.broken = false;
      toggle(balances)?.click();
      await settle();
      expect(names(balances)).toHaveLength(61);
    });

    it('has no button when all fit', async () => {
      server.quotas = budgets.slice(0, 4);
      const balances = make({ live: 'off' });
      await settle();
      expect(names(balances)).toHaveLength(4);
      expect(toggle(balances)).toBeNull();
    });
  });

  it('lays the rows out in one column under 600 px', async () => {
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const balances = make({ live: 'off' });
    await settle();
    const frame = balances.shadowRoot?.querySelector('.osb');
    observers[0]?.([{ contentRect: { width: 390 } } as ResizeObserverEntry], {} as ResizeObserver);
    expect(frame?.classList.contains('osb-narrow')).toBe(true);
    observers[0]?.([{ contentRect: { width: 900 } } as ResizeObserverEntry], {} as ResizeObserver);
    expect(frame?.classList.contains('osb-narrow')).toBe(false);
  });

  it('shows the theme it is given', async () => {
    const balances = make({ live: 'off', theme: 'dark' });
    await settle();
    expect(balances.shadowRoot?.adoptedStyleSheets).toContain(themeSheet('dark'));
    balances.setAttribute('theme', 'light');
    expect(balances.shadowRoot?.adoptedStyleSheets).toContain(themeSheet('light'));
  });

  it('reads again, once, after a burst of live changes, and stops following when taken out of the page', async () => {
    const balances = make({});
    await settle();
    expect(server.reads).toBe(1);
    expect(server.streams).toHaveLength(1);
    server.push?.('id: 7\nevent: message\ndata: {"ops":[{"op":"reload","reason":"quota"}]}\n\n');
    server.push?.('id: 8\nevent: message\ndata: {"ops":[{"op":"reload","reason":"quota"}]}\n\n');
    await settle(REFRESH_MS + 100);
    expect(server.reads).toBe(2);
    balances.remove();
    expect(server.streams[0]?.signal.aborted).toBe(true);
    server.push?.('id: 9\nevent: message\ndata: {"ops":[{"op":"reload","reason":"quota"}]}\n\n');
    await settle(REFRESH_MS + 100);
    expect(server.reads).toBe(2);
  });

  it('follows the stream again when put back in the page', async () => {
    const balances = make({});
    await settle();
    balances.remove();
    document.body.append(balances);
    await settle();
    expect(server.streams).toHaveLength(2);
    expect(server.streams[1]?.signal.aborted).toBe(false);
  });

  it('lets the stream go while the tab is hidden, and catches up when it shows', async () => {
    let state: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    try {
      make({});
      await settle();
      expect(server.reads).toBe(1);
      state = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      expect(server.streams[0]?.signal.aborted).toBe(true);
      state = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await settle(REFRESH_MS + 100);
      expect(server.streams).toHaveLength(2);
      expect(server.streams[1]?.signal.aborted).toBe(false);
      expect(server.reads).toBe(2);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });
});
