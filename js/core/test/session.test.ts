import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/api/client';
import type { Booking, BookingWrite, LiveOp, Problem, Warning } from '../src/api/types';
import type { StreamHandlers, SubscribeOptions } from '../src/live/subscribe';
import { type EditResult, TimelineController } from '../src/timeline/controller';
import type { BookingRows } from '../src/timeline/mapping';
import { type LoadKind, type SavedDetail, type SessionHost, ViewSession } from '../src/views/session';
import { B1, booking, fakeFetch, jsonResponse, problem, TYPE, timeline } from './fixtures';

const FROM = new Date('2026-12-14T00:00:00Z');
const TO = new Date('2026-12-15T00:00:00Z');

type Call =
  | ['load', LoadKind]
  | ['put', string, number]
  | ['remove', string]
  | ['offline', boolean]
  | ['refused', string]
  | ['saved', string, number]
  | ['deleted', string]
  | ['warned', number]
  | ['failed', string]
  | ['settled'];

/** A view as the session sees it: it records what it's told, and loads through the real controller. */
class Host implements SessionHost {
  controller: TimelineController | undefined;
  readonly calls: Call[] = [];
  /** The booking types it was told a refusal or a warning is about. */
  readonly about: (string | undefined)[] = [];
  loads = true;
  constructor(controller: TimelineController) {
    this.controller = controller;
  }
  async load(kind: LoadKind): Promise<boolean> {
    this.calls.push(['load', kind]);
    if (!this.loads || !this.controller) return false;
    await this.controller.load(FROM, TO);
    return true;
  }
  async put(rows: BookingRows): Promise<void> {
    this.calls.push(['put', rows.event.id, Number(rows.event.version)]);
  }
  remove(id: string): void {
    this.calls.push(['remove', id]);
  }
  offline(on: boolean): void {
    this.calls.push(['offline', on]);
  }
  refused(result: { problem: Problem }, type?: string): void {
    this.about.push(type);
    this.calls.push(['refused', result.problem.code]);
  }
  saved(detail: SavedDetail): void {
    this.calls.push(['saved', detail.booking.id, detail.booking.version]);
  }
  deleted(id: string): void {
    this.calls.push(['deleted', id]);
  }
  warned(warnings: readonly Warning[], type?: string): void {
    this.about.push(type);
    this.calls.push(['warned', warnings.length]);
  }
  failed(problem: Problem): void {
    this.calls.push(['failed', problem.code]);
  }
  settled(): void {
    this.calls.push(['settled']);
  }
  /** The calls but `settled`, which many steps make. */
  get told(): Call[] {
    return this.calls.filter(([name]) => name !== 'settled');
  }
}

/** The stream as `subscribe` would run it: the session's handlers, for a test to call. */
function fakeStream() {
  const runs: { handlers: StreamHandlers; options: SubscribeOptions }[] = [];
  const subscribe = (
    _client: unknown,
    _workspace: string,
    handlers: StreamHandlers,
    options: SubscribeOptions = {},
  ) => {
    runs.push({ handlers, options });
    return new Promise<void>(() => undefined);
  };
  return { runs, subscribe };
}

function written(b: Booking, warnings: Warning[] = []): BookingWrite {
  return { ...b, warnings } as BookingWrite;
}

function shown(b: Booking): LiveOp {
  return { op: 'booking', booking: b, allowed: ['update'] };
}

async function setUp(handler: (request: Request) => Response | Promise<Response> = () => jsonResponse({})) {
  const server = fakeFetch((request) =>
    request.url.includes('/timeline') ? jsonResponse({ ...timeline(), last_seq: 7 }) : handler(request),
  );
  const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
  const controller = new TimelineController({ client, workspaceId: timeline().workspace.id, timeZone: 'UTC' });
  await controller.load(FROM, TO);
  const host = new Host(controller);
  const stream = fakeStream();
  const session = new ViewSession(host, { subscribe: stream.subscribe });
  return { controller, host, session, stream, requests: server.requests };
}

/** A promise and its resolve, to answer when a test says. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ViewSession: edits', () => {
  it('lets a refused edit go back, and tells the view why', async () => {
    const { host, session } = await setUp();
    const finalize = vi.fn();
    const refusal: EditResult = { ok: false, problem: problem(409, 'booking.conflict'), reload: false };
    await session.edit(async () => refusal, finalize);
    expect(finalize).toHaveBeenCalledWith(false);
    expect(host.told).toEqual([['refused', 'booking.conflict']]);
    expect(session.busy).toBe(false);
  });

  it('keeps an accepted edit, then shows the server version, its warnings and tells the page', async () => {
    const { host, session } = await setUp();
    const order: string[] = [];
    const finalize = (ok: boolean) => order.push(`finalize ${ok}`);
    const warning = { code: 'booking.over_capacity', params: {} } as unknown as Warning;
    await session.edit(
      async () => ({ ok: true, booking: written(booking({ version: 4 }), [warning]), warnings: [warning] }),
      finalize,
    );
    expect(order).toEqual(['finalize true']);
    expect(host.told).toEqual([
      ['put', B1, 4],
      ['warned', 1],
      ['saved', B1, 4],
    ]);
  });

  it('says which type a refusal or a warning is about, where the edit has a booking', async () => {
    const refusal: EditResult = { ok: false, problem: problem(409, 'booking.conflict'), reload: false };
    const { host, session } = await setUp(() => jsonResponse(refusal.problem, 409));
    await session.edit(async () => refusal, vi.fn(), { held: B1 });
    await session.changeStatus('approve', B1, async () => ({}));
    await session.remove(B1);
    await session.edit(async () => ({ ok: true, booking: written(booking()), warnings: [] }), vi.fn());
    expect(host.about).toEqual([TYPE, TYPE, TYPE, TYPE]);
    // A new one, which the server refused: the view holds no booking to say.
    await session.edit(async () => refusal, vi.fn());
    expect(host.about.at(-1)).toBeUndefined();
  });

  it('keeps the held booking as the view shows it until the answer', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const answer = deferred<EditResult>();
    const editing = session.edit(
      () => answer.promise,
      () => undefined,
      { held: B1 },
    );
    expect(session.editing).toBe(true);
    stream.runs[0]?.handlers.ops(8, [shown(booking({ version: 5, description: 'Moved elsewhere' }))]);
    expect(host.told).toEqual([]);
    answer.resolve({ ok: false, problem: problem(409, 'booking.conflict'), reload: false });
    await editing;
    expect(host.told).toEqual([
      ['refused', 'booking.conflict'],
      ['put', B1, 5],
    ]);
    expect(session.editing).toBe(false);
  });

  it('asks before it sends an edit, if the view does: the booking waits, and a no lets it go back unsaid', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0;
    const answer = deferred<boolean>();
    const finalize = vi.fn();
    const send = vi.fn(
      async (): Promise<EditResult> => ({ ok: true, booking: written(booking({ version: 4 })), warnings: [] }),
    );
    const refused = session.edit(send, finalize, { held: B1, ask: () => answer.promise });
    stream.runs[0]?.handlers.ops(8, [shown(booking({ id: 'another', version: 6 }))]);
    expect([host.told, finalize.mock.calls, session.busy]).toEqual([[['put', 'another', 6]], [], true]);
    answer.resolve(false);
    await refused;
    expect(send).not.toHaveBeenCalled();
    expect(finalize.mock.calls).toEqual([[false]]);
    expect(host.told).toEqual([['put', 'another', 6]]);
    expect(session.busy).toBe(false);
    await session.edit(send, finalize, { held: B1, ask: async () => true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenLastCalledWith(true);
    // A question that breaks sends nothing: the edit goes back, and the user is told that something went wrong.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await session.edit(send, finalize, { held: B1, ask: () => Promise.reject(new Error('no dialog')) });
    expect(send).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenLastCalledWith(false);
  });

  it('takes the question back once somebody else changed the booking or took it off, and says why', async () => {
    for (const [op, code, after] of [
      [shown(booking({ version: 6 })), 'booking.stale', ['put', B1, 6]],
      // Cancelled, declined or deleted: the stream says only that it left.
      [{ op: 'booking_removed', id: B1 }, 'booking.gone', ['remove', B1]],
    ] as const) {
      const { host, session, stream, requests } = await setUp();
      session.startLive(true, true);
      host.calls.length = 0;
      const before = requests.length;
      const send = vi.fn();
      const finalize = vi.fn();
      let taken: AbortSignal | undefined;
      // As a dialog does: it closes at the signal, and nobody said yes.
      const ask = (changed: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          taken = changed;
          changed.addEventListener('abort', () => resolve(false));
        });
      const asked = [() => session.edit(send, finalize, { held: B1, ask }), () => session.remove(B1, finalize, ask)];
      const [edit, remove] = asked;
      const editing = edit?.();
      stream.runs[0]?.handlers.ops(8, [shown(booking({ version: 3 }))]); // what it shows already
      expect(taken?.aborted).toBe(false);
      stream.runs[0]?.handlers.ops(9, [op as LiveOp]);
      expect(taken?.aborted).toBe(true);
      await editing;
      // The bar goes back first; then the view shows what the other change made of it.
      expect([send.mock.calls, finalize.mock.calls]).toEqual([[], [[false]]]);
      expect(host.told).toEqual([['refused', code], after]);
      if (code === 'booking.stale') {
        host.calls.length = 0;
        const deleting = remove?.();
        stream.runs[0]?.handlers.ops(10, [shown(booking({ version: 7 }))]);
        await deleting;
        expect(host.told).toEqual([
          ['refused', code],
          ['put', B1, 7],
        ]);
      }
      expect([requests.length, session.busy]).toEqual([before, false]);
    }
  });

  it('asks nothing about a booking that changed while it was dragged, and leaves a yes to the server', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0;
    const dropped = session.hold(B1);
    stream.runs[0]?.handlers.ops(8, [shown(booking({ version: 6 }))]);
    const refused = { ok: false, problem: { code: 'booking.stale' }, reload: false } as unknown as EditResult;
    const [send, finalize] = [vi.fn(async () => refused), vi.fn()];
    // A question that is taken back before it opens is a no.
    const ask = vi.fn(async (changed: AbortSignal) => !changed.aborted);
    const editing = session.edit(send, finalize, { held: B1, ask });
    dropped();
    await editing;
    expect([ask.mock.calls.length, send.mock.calls, finalize.mock.calls]).toEqual([1, [], [[false]]]);
    expect(host.told).toEqual([
      ['refused', 'booking.stale'],
      ['put', B1, 6],
    ]);
    // Nothing to ask, or a yes just before: the server compares the versions, and its answer is the one shown.
    const answer = deferred<boolean>();
    const late = session.edit(send, finalize, { held: B1, ask: () => answer.promise });
    stream.runs[0]?.handlers.ops(9, [shown(booking({ version: 7 }))]);
    answer.resolve(true);
    await late;
    expect(send).toHaveBeenCalledTimes(1);
    expect(host.told.slice(2)).toEqual([
      ['refused', 'booking.stale'],
      ['put', B1, 7],
    ]);
  });

  it('counts an edit that throws as refused, with a reload', async () => {
    const { host, session } = await setUp();
    const refused = vi.spyOn(host, 'refused');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const finalize = vi.fn();
    await session.edit(async () => {
      throw new Error('boom');
    }, finalize);
    expect(finalize).toHaveBeenCalledWith(false);
    expect(refused.mock.calls[0]?.[0]).toMatchObject({ ok: false, problem: { code: 'unknown' }, reload: true });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('without a controller, lets the edit go back and sends nothing', async () => {
    const { host, session } = await setUp();
    host.controller = undefined;
    const send = vi.fn();
    const finalize = vi.fn();
    await session.edit(send, finalize);
    expect([send.mock.calls.length, finalize.mock.calls]).toEqual([0, [[false]]]);
  });
});

describe('ViewSession: a view that shows a booking its controller no longer holds', () => {
  it('refuses a drag, a status change and a delete of it without a request, and asks for a reload', async () => {
    const { host, session, requests } = await setUp();
    // The page switched to another workspace: the view's entries are the old one's until the new load succeeds.
    host.controller = new TimelineController({
      client: createApiClient({
        baseUrl: 'https://example.test/scheduler/',
        fetch: fakeFetch(() => jsonResponse({})).fetch,
      }),
      workspaceId: 'another-workspace',
    });
    const before = requests.length;
    const dropped = vi.fn();
    await session.edit((controller) => controller.move(B1, { start: FROM, end: TO }), dropped, { held: B1 });
    expect(dropped).toHaveBeenCalledWith(false);
    await session.changeStatus('approve', B1, async () => ({}));
    const deleted = vi.fn();
    await session.remove(B1, deleted);
    expect(deleted).toHaveBeenCalledWith(false);
    expect(requests.length).toBe(before);
    expect(host.told).toEqual([
      ['refused', 'not_found'],
      ['refused', 'not_found'],
      ['refused', 'not_found'],
    ]);
    expect(session.busy).toBe(false);
  });
});

describe('ViewSession: loads', () => {
  it('runs a load at once when idle', async () => {
    const { host, session } = await setUp();
    await session.requestLoad('range');
    expect(host.told).toEqual([['load', 'range']]);
  });

  it('defers loads while busy; a reload wins over a range; it runs once the last hold or edit ends', async () => {
    const { host, session } = await setUp();
    const release = session.hold(B1);
    const busy = session.busyUntil();
    await session.requestLoad('range');
    await session.requestLoad('reload');
    await session.requestLoad('range');
    expect(host.told).toEqual([]);
    release();
    expect(host.told).toEqual([]);
    busy();
    busy(); // once is enough
    await vi.waitFor(() => expect(host.told).toEqual([['load', 'reload']]));
    release();
    await session.whenIdle();
    expect(host.told).toEqual([['load', 'reload']]);
  });

  it('answers whenIdle at once when idle, and else once the view is idle', async () => {
    const { session } = await setUp();
    await session.whenIdle();
    const release = session.hold(B1);
    let woke = false;
    void session.whenIdle().then(() => {
      woke = true;
    });
    await Promise.resolve();
    expect(woke).toBe(false);
    release();
    await vi.waitFor(() => expect(woke).toBe(true));
  });

  it('tells the view a filter may apply when an edit is answered and when a hold ends', async () => {
    const { host, session } = await setUp();
    const release = session.hold(B1);
    expect(host.calls).toEqual([]);
    release();
    expect(host.calls).toEqual([['settled']]);
    await session.edit(
      async () => ({ ok: false, problem: problem(409, 'x'), reload: false }),
      () => undefined,
    );
    expect(host.calls.filter(([name]) => name === 'settled')).toHaveLength(2);
  });
});

describe('ViewSession: live', () => {
  it('follows the stream only when enabled and visible, once per controller, from its last seq', async () => {
    const { session, stream } = await setUp();
    session.startLive(false, true);
    session.startLive(true, false);
    expect(stream.runs).toHaveLength(0);
    session.startLive(true, true);
    session.startLive(true, true);
    expect(stream.runs).toHaveLength(1);
    expect(stream.runs[0]?.options.after).toBe(7);
    session.stopLive();
    expect(stream.runs[0]?.options.signal?.aborted).toBe(true);
    session.startLive(true, true);
    expect(stream.runs).toHaveLength(2);
  });

  it('starts no stream before a load said where from', async () => {
    const server = fakeFetch(() => jsonResponse({}));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const host = new Host(new TimelineController({ client, workspaceId: 'w', timeZone: 'UTC' }));
    const stream = fakeStream();
    new ViewSession(host, { subscribe: stream.subscribe }).startLive(true, true);
    expect(stream.runs).toHaveLength(0);
  });

  it('applies the stream to the view, shows offline, and tells of a stream that ended', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const handlers = stream.runs[0]?.handlers;
    handlers?.ops(8, [shown(booking({ version: 4 }))]);
    handlers?.ops(9, [{ op: 'booking_removed', id: B1 }]);
    handlers?.status?.(false);
    handlers?.status?.(true);
    handlers?.end?.('forbidden');
    expect(host.told).toEqual([
      ['put', B1, 4],
      ['remove', B1],
      ['offline', true],
      ['offline', false],
      ['offline', false],
      ['failed', 'forbidden'],
    ]);
    session.startLive(true, true); // a stream that ended starts again
    expect(stream.runs).toHaveLength(2);
  });

  it('ignores a stream it stopped following', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const old = stream.runs[0]?.handlers;
    session.stopLive();
    host.calls.length = 0;
    old?.ops(8, [shown(booking({ version: 4 }))]);
    old?.status?.(false);
    old?.end?.('gone');
    expect(host.told).toEqual([]);
  });

  it('holds a booking’s live changes until release', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const release = session.hold(B1);
    stream.runs[0]?.handlers.ops(8, [shown(booking({ version: 4 }))]);
    expect(host.told).toEqual([]);
    release();
    expect(host.told).toEqual([['put', B1, 4]]);
  });

  it('tells a view that wants to know of each message, and of a resync, not of a stream it left', async () => {
    const { host, session, stream } = await setUp();
    const streamed = vi.fn();
    Object.assign(host, { streamed });
    session.startLive(true, true);
    const handlers = stream.runs[0]?.handlers;
    handlers?.ops(8, []);
    handlers?.ops(9, [{ op: 'booking_removed', id: B1 }]);
    expect(streamed).toHaveBeenCalledTimes(2);
    await handlers?.resync();
    expect(streamed).toHaveBeenCalledTimes(3);
    host.loads = false;
    await expect(handlers?.resync()).rejects.toThrow();
    session.stopLive();
    handlers?.ops(10, []);
    expect(streamed).toHaveBeenCalledTimes(3);
  });

  it('reloads for a reload op at most once a second', async () => {
    vi.useFakeTimers();
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const reload: LiveOp = { op: 'reload', reason: 'rules' } as LiveOp;
    stream.runs[0]?.handlers.ops(8, [reload]);
    stream.runs[0]?.handlers.ops(9, [reload]);
    stream.runs[0]?.handlers.ops(10, [reload]);
    expect(host.told).toEqual([['load', 'reload']]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.told).toEqual([
      ['load', 'reload'],
      ['load', 'reload'],
    ]);
  });

  it('resyncs once idle: loads again and answers the new last seq', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const release = session.hold(B1);
    const resynced = stream.runs[0]?.handlers.resync();
    await Promise.resolve();
    expect(host.told).toEqual([]);
    release();
    await expect(resynced).resolves.toBe(7);
    expect(host.told).toEqual([['load', 'reload']]);
  });

  it('refuses a resync for a controller the view replaced, or a load that failed', async () => {
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    host.loads = false;
    await expect(stream.runs[0]?.handlers.resync()).rejects.toThrow();
    host.loads = true;
    host.controller = new TimelineController({
      client: createApiClient({ baseUrl: 'https://example.test/' }),
      workspaceId: 'w',
    });
    await expect(stream.runs[0]?.handlers.resync()).rejects.toThrow();
  });

  it('reset stops the stream, forgets a deferred load and wakes what waits', async () => {
    vi.useFakeTimers();
    const { host, session, stream } = await setUp();
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const reload: LiveOp = { op: 'reload', reason: 'rules' } as LiveOp;
    stream.runs[0]?.handlers.ops(8, [reload]);
    stream.runs[0]?.handlers.ops(9, [reload]); // waits for the throttle
    session.busyUntil();
    await session.requestLoad('reload');
    let woke = false;
    void session.whenIdle().then(() => {
      woke = true;
    });
    session.reset();
    await vi.advanceTimersByTimeAsync(5000);
    expect(woke).toBe(true);
    expect(stream.runs[0]?.options.signal?.aborted).toBe(true);
    expect(host.told.filter(([name]) => name === 'load')).toEqual([['load', 'reload']]);
  });
});

describe('ViewSession: status changes and deletes', () => {
  function statusServer(status: Booking['status'], version = 4) {
    return (request: Request) =>
      request.method === 'POST' && /\/(approve|decline|cancel)$/.test(new URL(request.url).pathname)
        ? jsonResponse(booking({ status, version }), 200, { etag: `"${version}"` })
        : jsonResponse({});
  }

  it('sends nothing when the user closes the dialog', async () => {
    const { host, session, requests } = await setUp(statusServer('confirmed'));
    const before = requests.length;
    await session.changeStatus('approve', B1, async () => null);
    expect(requests.length).toBe(before);
    expect(host.told).toEqual([]);
  });

  it('puts a booking that still shows, removes one that no longer does, and tells the page either way', async () => {
    const shownCase = await setUp(statusServer('confirmed'));
    await shownCase.session.changeStatus('approve', B1, async () => ({ comment: 'ok' }));
    expect(shownCase.host.told).toEqual([
      ['put', B1, 4],
      ['saved', B1, 4],
    ]);
    const sent = shownCase.requests.at(-1);
    expect(new URL(sent?.url ?? '').pathname).toMatch(/\/approve$/);
    expect(await sent?.json()).toEqual({ comment: 'ok' });
    const goneCase = await setUp(statusServer('cancelled', 5));
    await goneCase.session.changeStatus('cancel', B1, async () => ({}));
    expect(goneCase.host.told).toEqual([
      ['remove', B1],
      ['saved', B1, 5],
    ]);
  });

  it('checks out and returns through the same path, with release only on a return', async () => {
    const out = await setUp(() => jsonResponse(booking({ checked_out_at: '2026-12-14T09:00:00Z', version: 4 })));
    await out.session.changeStatus('check_out', B1, async () => ({ comment: 'With charger', release: true }));
    let sent = out.requests.at(-1);
    expect(new URL(sent?.url ?? '').pathname).toMatch(/\/check-out$/);
    expect(await sent?.json()).toEqual({ comment: 'With charger' });
    expect(out.host.told).toEqual([
      ['put', B1, 4],
      ['saved', B1, 4],
    ]);
    const back = await setUp(() => jsonResponse(booking({ returned_at: '2026-12-14T10:00:00Z', version: 4 })));
    await back.session.changeStatus('return', B1, async () => ({ release: true }));
    sent = back.requests.at(-1);
    expect(new URL(sent?.url ?? '').pathname).toMatch(/\/return$/);
    expect(await sent?.json()).toEqual({ release: true });
  });

  it('holds the booking while the user decides, and tells of a refusal', async () => {
    const { host, session, stream } = await setUp(() => jsonResponse(problem(412, 'precondition_failed'), 412));
    session.startLive(true, true);
    host.calls.length = 0; // starting tells the view it's online
    const answer = deferred<{ comment?: string } | null>();
    const changing = session.changeStatus('decline', B1, () => answer.promise);
    stream.runs[0]?.handlers.ops(8, [shown(booking({ version: 6 }))]);
    expect(host.told).toEqual([]);
    answer.resolve({});
    await changing;
    expect(host.told).toEqual([
      ['refused', 'precondition_failed'],
      ['put', B1, 6],
    ]);
  });

  it('deletes: Bryntum keeps the removal, or the view removes the row; a refusal lets it stay', async () => {
    const ok = await setUp((request) =>
      request.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({}),
    );
    const finalize = vi.fn();
    await ok.session.remove(B1, finalize);
    expect(finalize).toHaveBeenCalledWith(true);
    expect(ok.host.told).toEqual([['deleted', B1]]);
    const again = await setUp((request) =>
      request.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({}),
    );
    await again.session.remove(B1);
    expect(again.host.told).toEqual([
      ['remove', B1],
      ['deleted', B1],
    ]);
    const refused = await setUp((request) =>
      request.method === 'DELETE' ? jsonResponse(problem(403, 'forbidden'), 403) : jsonResponse({}),
    );
    const kept = vi.fn();
    await refused.session.remove(B1, kept);
    expect(kept).toHaveBeenCalledWith(false);
    expect(refused.host.told).toEqual([['refused', 'forbidden']]);
  });

  it('asks before it deletes, if the view does: a no sends nothing, and the booking stays', async () => {
    const { host, session, requests } = await setUp((request) =>
      request.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({}),
    );
    const before = requests.length;
    const finalize = vi.fn();
    await session.remove(B1, finalize, async () => false);
    expect(requests.length).toBe(before);
    expect(finalize.mock.calls).toEqual([[false]]);
    expect(host.told).toEqual([]);
    expect(session.busy).toBe(false);
    const answer = deferred<boolean>();
    const deleting = session.remove(B1, undefined, () => answer.promise);
    expect([session.busy, requests.length]).toEqual([true, before]);
    answer.resolve(true);
    await deleting;
    expect(host.told).toEqual([
      ['remove', B1],
      ['deleted', B1],
    ]);
  });
});
