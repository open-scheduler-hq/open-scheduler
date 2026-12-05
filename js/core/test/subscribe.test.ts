import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ApiClient, createApiClient, refreshesHeaders } from '../src/api/client';
import type { LiveOp } from '../src/api/types';
import { type StreamHandlers, subscribe } from '../src/live/subscribe';
import { jsonResponse, problem, WS } from './fixtures';

const encoder = new TextEncoder();
const BUSY: LiveOp = { op: 'reload', reason: 'busy' };
const ROLE: LiveOp = { op: 'reload', reason: 'role_assignment' };

/** A stream answer the test writes to as it goes; `drop()` ends it as a lost connection does. */
class Wire {
  readonly response: Response;
  #controller!: ReadableStreamDefaultController<Uint8Array>;

  constructor(signal: AbortSignal) {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#controller = controller;
      },
    });
    signal.addEventListener('abort', () => this.#controller.error(new DOMException('aborted', 'AbortError')));
    this.response = new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  }

  send(...frames: string[]): void {
    for (const frame of frames) this.#controller.enqueue(encoder.encode(frame));
  }

  drop(): void {
    this.#controller.close();
  }
}

type Answer = 'wire' | 'unreachable' | 'hang' | Response;

/**
 * A server that gives each request the next answer: a stream to write to, a network failure, no answer at all until the
 * request is aborted, or a response.
 */
function server(answers: Answer[], getHeaders?: () => Record<string, string>) {
  const requests: Request[] = [];
  const wires: Wire[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push(request);
    const answer = answers.shift();
    if (answer === undefined) throw new Error(`no answer left for request ${requests.length}`);
    if (answer === 'unreachable') throw new TypeError('fetch failed');
    if (answer === 'hang') {
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    if (answer !== 'wire') return answer;
    const wire = new Wire(request.signal);
    wires.push(wire);
    return wire.response;
  };
  const client: ApiClient = createApiClient({
    baseUrl: 'https://example.test/scheduler/',
    fetch: fetch as typeof globalThis.fetch,
    ...(getHeaders ? { getHeaders } : {}),
  });
  return { client, requests, wires };
}

function ops(seq: number, ...list: LiveOp[]): string {
  return `id: ${seq}\ndata: ${JSON.stringify({ ops: list })}\n\n`;
}

/** Handlers that write down what they're told; `resync` answers `next()`. */
function recorder(next: () => Promise<number> = async () => 0) {
  const seen: unknown[][] = [];
  const handlers: StreamHandlers = {
    ops: (seq, list) => seen.push(['ops', seq, list]),
    status: (online) => seen.push(['status', online]),
    resync: async () => {
      seen.push(['resync']);
      return next();
    },
    end: (ending, failed) => seen.push(['end', ending, failed?.code]),
  };
  return { seen, handlers };
}

function sent(request: Request | undefined): { after: string | null; lastEventId: string | null } {
  const url = new URL(request?.url ?? 'https://invalid');
  return { after: url.searchParams.get('after'), lastEventId: request?.headers.get('last-event-id') ?? null };
}

const stops: AbortController[] = [];

function stopper(): AbortSignal {
  const stop = new AbortController();
  stops.push(stop);
  return stop.signal;
}

afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort();
  vi.restoreAllMocks();
});

describe('subscribe', () => {
  it("goes on after the seq it's given, and hands over each message's ops with its seq", async () => {
    const { client, requests, wires } = server(['wire']);
    const { seen, handlers } = recorder();
    const stop = new AbortController();
    const done = subscribe(client, WS, handlers, { after: 5, signal: stop.signal, backoff: () => 0 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    expect(new URL(requests[0]?.url ?? '').pathname).toBe(`/scheduler/v1/workspaces/${WS}/stream`);
    expect(sent(requests[0])).toEqual({ after: '5', lastEventId: null });
    wires[0]?.send(ops(6, BUSY), 'event: ping\nid: 6\ndata: {}\n\n', ops(7, ROLE, BUSY));
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    stop.abort();
    await done;
    expect(seen).toEqual([
      ['status', true],
      ['ops', 6, [BUSY]],
      ['ops', 7, [ROLE, BUSY]],
    ]);
  });

  it('without a seq, goes on from now', async () => {
    const { client, requests, wires } = server(['wire']);
    void subscribe(client, WS, recorder().handlers, { signal: stopper(), backoff: () => 0 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    expect(sent(requests[0])).toEqual({ after: null, lastEventId: null });
  });

  it('after a lost connection, says it is offline, waits, and goes on with Last-Event-ID', async () => {
    const { client, requests, wires } = server(['wire', 'wire']);
    const { seen, handlers } = recorder();
    const waits: number[] = [];
    const backoff = (attempt: number) => {
      waits.push(attempt);
      return 0;
    };
    void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.send(ops(6, BUSY), 'event: ping\nid: 9\ndata: {}\n\n');
    wires[0]?.drop();
    await vi.waitFor(() => expect(wires).toHaveLength(2));
    expect(sent(requests[1])).toEqual({ after: null, lastEventId: '9' }); // a ping moves it on too
    wires[1]?.send(ops(10, ROLE));
    await vi.waitFor(() => expect(seen).toContainEqual(['ops', 10, [ROLE]]));
    expect(waits).toEqual([1]);
    expect(seen.filter(([kind]) => kind === 'status')).toEqual([
      ['status', true],
      ['status', false],
      ['status', true],
    ]);
  });

  it('drops a connection that stays quiet longer than `idle`, and goes on with Last-Event-ID', async () => {
    // A proxy or a network that stalls without closing the connection: the server pings every 15 seconds, so a
    // silence longer than `idle` means the connection is gone (review I3).
    const { client, requests, wires } = server(['wire', 'wire']);
    const { seen, handlers } = recorder();
    const backoff = (attempt: number) => (attempt === 1 ? 0 : 60_000);
    void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff, idle: 50 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.send('event: ping\nid: 8\ndata: {}\n\n');
    await vi.waitFor(() => expect(wires).toHaveLength(2));
    expect(requests[0]?.signal.aborted).toBe(true);
    expect(sent(requests[1])).toEqual({ after: null, lastEventId: '8' });
    await vi.waitFor(() => expect(requests[1]?.signal.aborted).toBe(true)); // quiet from the start: dropped too
    expect(seen).toEqual([
      ['status', true],
      ['status', false],
      ['status', true],
      ['status', false],
    ]);
  });

  it('counts a connection that never answers as dropped after `idle`', async () => {
    const { client, requests } = server(['hang', 'wire']);
    const { seen, handlers } = recorder();
    void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff: () => 60_000, idle: 50 });
    await vi.waitFor(() => expect(seen).toEqual([['status', false]]));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.signal.aborted).toBe(true);
  });

  it('waits longer after each failure in a row, and starts over once a message comes', async () => {
    const unavailable = jsonResponse(problem(503, 'unavailable'), 503);
    const { client, wires } = server([unavailable, 'unreachable', 'wire', 'unreachable', 'wire']);
    const waits: number[] = [];
    const backoff = (attempt: number) => {
      waits.push(attempt);
      return 0;
    };
    void subscribe(client, WS, recorder().handlers, { after: 5, signal: stopper(), backoff });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    expect(waits).toEqual([1, 2]);
    wires[0]?.send(ops(6, BUSY));
    wires[0]?.drop();
    await vi.waitFor(() => expect(wires).toHaveLength(2));
    expect(waits).toEqual([1, 2, 1, 2]);
  });

  it.each(['max_age', 'expired'])(
    'after a restart (%s), resyncs without going offline, and goes on after the seq the resync gives',
    async (reason) => {
      const { client, requests, wires } = server(['wire', 'wire']);
      const { seen, handlers } = recorder(async () => 40);
      const backoff = vi.fn(() => 0);
      void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff });
      await vi.waitFor(() => expect(wires).toHaveLength(1));
      wires[0]?.send(ops(6, BUSY), `event: restart\ndata: {"reason":"${reason}"}\n\n`);
      await vi.waitFor(() => expect(wires).toHaveLength(2));
      expect(sent(requests[1])).toEqual({ after: '40', lastEventId: null });
      expect(backoff).not.toHaveBeenCalled();
      expect(seen).toEqual([['status', true], ['ops', 6, [BUSY]], ['resync']]);
    },
  );

  it('tries again when the resync fails', async () => {
    const { client, requests, wires } = server(['wire', 'wire', 'wire']);
    const answers = [() => Promise.reject(new Error('offline')), () => Promise.resolve(40)];
    const { seen, handlers } = recorder(() => (answers.shift() ?? (() => Promise.resolve(0)))());
    void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff: () => 0 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.send('event: restart\ndata: {"reason":"expired"}\n\n');
    await vi.waitFor(() => expect(wires).toHaveLength(2));
    expect(sent(requests[1])).toEqual({ after: null, lastEventId: '5' }); // still where it was: it hears again
    wires[1]?.send('event: restart\ndata: {"reason":"expired"}\n\n');
    await vi.waitFor(() => expect(wires).toHaveLength(3));
    expect(sent(requests[2])).toEqual({ after: '40', lastEventId: null });
    expect(seen.filter(([kind]) => kind === 'resync')).toHaveLength(2);
  });

  it.each([
    ['forbidden', 'event: forbidden\ndata: {}\n\n'],
    ['gone', 'event: gone\ndata: {}\n\n'],
  ])('ends for good when the stream says %s', async (ending, frame) => {
    const { client, wires } = server(['wire']);
    const { seen, handlers } = recorder();
    const done = subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff: () => 0 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.send(frame);
    await done;
    expect(seen).toEqual([
      ['status', true],
      ['end', ending, undefined],
    ]);
  });

  it.each([
    [403, 'forbidden', 'forbidden'],
    [404, 'not_found', 'gone'],
    [401, 'unauthenticated', 'failed'],
    [422, 'validation_failed', 'failed'],
  ])('ends for good when connecting answers %i', async (status, code, ending) => {
    const { client } = server([jsonResponse(problem(status, code), status)]);
    const { seen, handlers } = recorder();
    await subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff: () => 0 });
    expect(seen).toEqual([['end', ending, code]]);
  });

  it('stops when the signal says so, also while it waits to connect again', async () => {
    const { client, wires } = server(['wire', 'unreachable']);
    const stop = new AbortController();
    const { seen, handlers } = recorder();
    const done = subscribe(client, WS, handlers, { after: 5, signal: stop.signal, backoff: () => 60_000 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.drop();
    await vi.waitFor(() => expect(seen).toContainEqual(['status', false]));
    stop.abort();
    await done; // no minute's wait
    expect(seen).toEqual([
      ['status', true],
      ['status', false],
    ]);
  });

  it("sends the host's headers each time it connects", async () => {
    let token = 0;
    const { client, requests, wires } = server(['wire', 'wire'], () => ({ Authorization: `Bearer t${++token}` }));
    void subscribe(client, WS, recorder().handlers, { after: 5, signal: stopper(), backoff: () => 0 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.drop();
    await vi.waitFor(() => expect(wires).toHaveLength(2));
    expect(requests.map((request) => request.headers.get('authorization'))).toEqual(['Bearer t1', 'Bearer t2']);
  });

  it('logs a handler that throws, and goes on', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { client, wires } = server(['wire']);
    const { seen, handlers } = recorder();
    const throwing: StreamHandlers = {
      ...handlers,
      ops: (seq, list) => {
        handlers.ops(seq, list);
        if (seq === 6) throw new Error('boom');
      },
    };
    void subscribe(client, WS, throwing, { after: 5, signal: stopper(), backoff: () => 0 });
    await vi.waitFor(() => expect(wires).toHaveLength(1));
    wires[0]?.send(ops(6, BUSY), ops(7, ROLE));
    await vi.waitFor(() => expect(seen).toContainEqual(['ops', 7, [ROLE]]));
    expect(error).toHaveBeenCalledOnce();
  });

  describe('a 401 on a reconnect (M6 spec §2.8)', () => {
    const unauthenticated = () => jsonResponse(problem(401, 'unauthenticated'), 401);
    const RESTART = 'event: restart\ndata: {"reason": "expired"}\n\n';

    /** A client with `getHeaders`, counting its calls, and the waits `backoff` was asked for. */
    function refreshing(answers: Answer[]) {
      let calls = 0;
      const made = server(answers, () => ({ Authorization: `Bearer t${++calls}` }));
      const waits: number[] = [];
      const backoff = (attempt: number) => {
        waits.push(attempt);
        return 0;
      };
      return { ...made, waits, backoff, calls: () => calls };
    }

    it('marks the clients that refresh their headers', () => {
      expect(refreshesHeaders(server([]).client)).toBe(false);
      expect(refreshesHeaders(server([], () => ({})).client)).toBe(true);
    });

    it('tries again after a restart until the headers pass, waiting as after any failure', async () => {
      const { client, wires, waits, backoff, calls } = refreshing([
        'wire',
        unauthenticated(),
        unauthenticated(),
        'wire',
      ]);
      const { seen, handlers } = recorder(async () => 9);
      void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff });
      await vi.waitFor(() => expect(wires).toHaveLength(1));
      wires[0]?.send(RESTART);
      await vi.waitFor(() => expect(wires).toHaveLength(2));
      expect(calls()).toBe(4); // asked for each attempt
      expect(waits).toEqual([1, 2]);
      expect(seen.filter(([kind]) => kind === 'end')).toEqual([]);
    });

    it('ends with `failed` after four 401s in a row', async () => {
      const answers: Answer[] = ['wire', unauthenticated(), unauthenticated(), unauthenticated(), unauthenticated()];
      const { client, requests, wires, backoff } = refreshing(answers);
      const { seen, handlers } = recorder();
      const done = subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff });
      await vi.waitFor(() => expect(wires).toHaveLength(1));
      wires[0]?.drop();
      await done;
      expect(requests).toHaveLength(5);
      expect(seen.at(-1)).toEqual(['end', 'failed', 'unauthenticated']);
    });

    it('starts the count again after a connection is answered', async () => {
      const three = () => [unauthenticated(), unauthenticated(), unauthenticated()];
      const { client, wires, backoff } = refreshing(['wire', ...three(), 'wire', ...three(), 'wire']);
      const { seen, handlers } = recorder();
      void subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff });
      await vi.waitFor(() => expect(wires).toHaveLength(1));
      wires[0]?.drop();
      await vi.waitFor(() => expect(wires).toHaveLength(2));
      wires[1]?.drop();
      await vi.waitFor(() => expect(wires).toHaveLength(3));
      expect(seen.filter(([kind]) => kind === 'end')).toEqual([]);
    });

    it('ends at once on the first connection', async () => {
      const { client, requests, backoff } = refreshing([unauthenticated()]);
      const { seen, handlers } = recorder();
      await subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff });
      expect(requests).toHaveLength(1);
      expect(seen).toEqual([['end', 'failed', 'unauthenticated']]);
    });

    it('ends at once for a client without getHeaders, whose next try would send the same', async () => {
      const { client, requests, wires } = server(['wire', unauthenticated()]);
      const { seen, handlers } = recorder();
      const done = subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff: () => 0 });
      await vi.waitFor(() => expect(wires).toHaveLength(1));
      wires[0]?.drop();
      await done;
      expect(requests).toHaveLength(2);
      expect(seen.at(-1)).toEqual(['end', 'failed', 'unauthenticated']);
    });

    it('ends at once with unauthorizedRetries: 0', async () => {
      const { client, requests, wires, backoff } = refreshing(['wire', unauthenticated()]);
      const { seen, handlers } = recorder();
      const done = subscribe(client, WS, handlers, { after: 5, signal: stopper(), backoff, unauthorizedRetries: 0 });
      await vi.waitFor(() => expect(wires).toHaveLength(1));
      wires[0]?.drop();
      await done;
      expect(requests).toHaveLength(2);
      expect(seen.at(-1)).toEqual(['end', 'failed', 'unauthenticated']);
    });
  });
});
