// @vitest-environment happy-dom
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
  streams: Request[];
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
    if (path === '/v1/quotas/q-leave/balances') return json({ items: [balance] });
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
    server = { quotas: [quota], reads: 0, streams: [] };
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
    expect(shown).toContain('Used: 2 days');
    expect(shown).toContain('Requested: 1 day');
    expect(shown).toContain('4 days expire on Mar 31, 2028');
    expect(balances.hidden).toBe(false);
  });

  it('speaks German', async () => {
    const balances = make({ live: 'off', locale: 'de' });
    await settle();
    const shown = text(balances);
    expect(shown).toContain('14 Tage übrig');
    expect(shown).toContain('Anspruch: 13 Tage von 30 Tage');
    expect(shown).toContain('4 Tage verfallen am 31.03.2028');
  });

  it('hides itself without quotas', async () => {
    server.quotas = [];
    const balances = make({ live: 'off' });
    await settle();
    expect(balances.hidden).toBe(true);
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

  it('follows the stream again when put back in the page (final review, finding 3)', async () => {
    const balances = make({});
    await settle();
    balances.remove();
    document.body.append(balances);
    await settle();
    expect(server.streams).toHaveLength(2);
    expect(server.streams[1]?.signal.aborted).toBe(false);
  });

  it('lets the stream go while the tab is hidden, and catches up when it shows (final review, finding 4)', async () => {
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
