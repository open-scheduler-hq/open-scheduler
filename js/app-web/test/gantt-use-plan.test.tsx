/**
 * A plan as a page holds it (use-plan.ts): read with each new stream, or after half a second without one, asked every 30
 * seconds while there is none, told of changes by the stream, sent at once when the connection is back, and closed when
 * the page is left. Under StrictMode, as `main.tsx` renders the app.
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../src/App';
import { usePlan } from '../src/products/gantt/use-plan';
import { useChanges } from '../src/reads/live';
import { GANTT_WORKSPACE, type GanttWorld, ganttWorld, PLAN, taskId } from './gantt';

const ONE = '/api/v1/plugins/products/gantt/plans/{plan_id}';

const realTimeout = globalThis.setTimeout;
/** The requests without an answer yet. */
let asked = 0;

beforeEach(() => {
  asked = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** `fetch`, with what is under way counted. */
function counted(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (...request) => {
    asked += 1;
    try {
      return await fetch(...request);
    } finally {
      asked -= 1;
    }
  };
}

/**
 * Lets `ms` go by. The clock stands still while an answer is under way: with `OS_TEST_LATE` (fake-api.ts) it comes late
 * by the real clock, and may lead to the next request.
 */
async function pass(ms: number): Promise<void> {
  const answered = async () => {
    while (asked > 0) await act(() => new Promise((resolve) => realTimeout(resolve, 5)));
  };
  await answered();
  for (let left = ms; left > 0; left -= 500) {
    await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 500)));
    await answered();
  }
}

function open(options: GanttWorld = {}, down = false) {
  const api = ganttWorld(options);
  api.stream.down = down;
  const wrapper = (props: { children: ReactNode }) => (
    <MemoryRouter>
      <AppProviders fetchImpl={counted(api.fetch)}>{props.children}</AppProviders>
    </MemoryRouter>
  );
  const hook = renderHook(() => usePlan(GANTT_WORKSPACE, PLAN), { wrapper, reactStrictMode: true });
  const count = (end: string, method = 'GET') =>
    api.requests.filter((request) => request.method === method && request.path.endsWith(end)).length;
  return {
    api,
    ...hook,
    reads: () => count(`/plans/${PLAN}`),
    asks: () => count(`/plans/${PLAN}/changes`),
    sends: () => count(`/plans/${PLAN}/changes`, 'POST'),
    state: () => hook.result.current.state,
  };
}

/** A change made by somebody else, on the server alone. */
const elsewhere = (api: ReturnType<typeof ganttWorld>, name: string) =>
  api.server.change('u-ben', crypto.randomUUID(), [
    { op: 'task.change', id: taskId(1), version: api.server.tasks.get(taskId(1))?.version ?? 0, name },
  ]);

describe('a plan with its stream', () => {
  it('is read once, as soon as the stream is there', async () => {
    const plan = open();
    await pass(100);
    expect(plan.state().phase).toBe('ready');
    expect(plan.state().tasks.map((task) => task.name)).toEqual(['Task 1']);
    await pass(2000);
    expect(plan.reads()).toBe(1);
  });

  it('reads what changed when the stream tells of this plan, and of no other', async () => {
    const plan = open();
    await pass(100);
    elsewhere(plan.api, 'Dig deeper');
    plan.api.stream.heard(taskId(99), { revision: 2 });
    plan.api.stream.heard(PLAN, { revision: 2 }, 'products.other_thing');
    await pass(100);
    expect(plan.asks()).toBe(0);
    plan.api.stream.heard(PLAN, { revision: 2 });
    await pass(100);
    expect(plan.asks()).toBe(1);
    expect(plan.state().tasks[0]?.name).toBe('Dig deeper');
  });

  it('is read whole again with each new stream', async () => {
    const plan = open();
    await pass(100);
    elsewhere(plan.api, 'While the stream started over');
    plan.api.stream.restart();
    await pass(2000);
    expect(plan.reads()).toBe(2);
    expect(plan.state().tasks[0]?.name).toBe('While the stream started over');

    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    elsewhere(plan.api, 'While the tab was hidden');
    await pass(120_000);
    // Nothing is asked for a tab nobody sees.
    expect(plan.reads() + plan.asks()).toBe(2);
    visible.mockReturnValue('visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await pass(100);
    expect(plan.reads()).toBe(3);
    expect(plan.state().tasks[0]?.name).toBe('While the tab was hidden');
  });
});

describe('a plan without a stream', () => {
  it('is read after half a second and asked for every 30 seconds, until the stream is there', async () => {
    const plan = open({}, true);
    // The half second starts with the page, which comes once the app has read its status.
    while (!plan.api.requests.some((request) => request.path.endsWith('/stream'))) await pass(1);
    await pass(400);
    expect(plan.reads()).toBe(0);
    await pass(200);
    expect(plan.reads()).toBe(1);
    elsewhere(plan.api, 'Asked for');
    await pass(29_000);
    expect(plan.asks()).toBe(0);
    await pass(1000);
    expect(plan.asks()).toBe(1);
    expect(plan.state().tasks[0]?.name).toBe('Asked for');

    plan.api.stream.down = false;
    await pass(31_000); // the stream's next try
    expect(plan.reads()).toBe(2);
    const before = plan.asks();
    await pass(90_000);
    // The fake stream never pings, so it counts as lost after 45 quiet seconds and comes back at once.
    expect(plan.asks()).toBeLessThanOrEqual(before + 1);
  });
});

describe('what isn’t saved yet', () => {
  it('holds the tab back, and goes out again as soon as the browser is online', async () => {
    let lost = true;
    const plan = open({
      more: {
        [`POST ${ONE}/changes`]: (request) => {
          if (lost) throw new TypeError('no connection');
          const body = request.body as { id: string; operations: never[] };
          return new Response(JSON.stringify(plan.api.server.change('u-alice', body.id, body.operations)), {
            headers: { 'content-type': 'application/json' },
          });
        },
      },
    });
    await pass(100);
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    act(() => {
      void plan.result.current.store?.send([{ op: 'task.change', id: taskId(1), version: 1, name: 'Dig' }]);
    });
    await pass(10);
    expect(plan.state().offline).toBe(true);
    expect(leave()).toBe(true);
    lost = false;
    const before = plan.sends();
    act(() => void window.dispatchEvent(new Event('online')));
    await pass(10);
    expect(plan.sends()).toBe(before + 1);
    expect(plan.state().saving).toBe(false);
    expect(leave()).toBe(false);
  });

  it('is let go with the page: nothing is read or asked for after it was left', async () => {
    const plan = open({}, true);
    await pass(600);
    plan.unmount();
    const before = plan.api.requests.length;
    await pass(200_000);
    expect(plan.api.requests.length).toBe(before);
  });
});

describe('a page that follows bookings', () => {
  it('doesn’t read again for a plugin’s own events', async () => {
    const api = ganttWorld();
    const changed = vi.fn();
    const wrapper = (props: { children: ReactNode }) => (
      <MemoryRouter>
        <AppProviders fetchImpl={counted(api.fetch)}>{props.children}</AppProviders>
      </MemoryRouter>
    );
    renderHook(() => useChanges(GANTT_WORKSPACE, true, changed), { wrapper });
    while (!api.requests.some((request) => request.path.endsWith('/stream'))) await pass(1);
    await pass(100);
    api.stream.heard(PLAN, { revision: 2 });
    await pass(2000);
    expect(changed).not.toHaveBeenCalled();
    // A new stream may have missed a booking's change: then it reads.
    api.stream.restart();
    await pass(2000);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
