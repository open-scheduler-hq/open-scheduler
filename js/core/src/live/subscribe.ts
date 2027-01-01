/**
 * A workspace's stream of changes (M3 spec §6.2, §6.5, §6.6): Server-Sent Events read over `fetch`, so a host that
 * uses tokens sends them as headers (`ApiClient`'s `getHeaders`), never in the URL.
 *
 * It connects after the seq it's given, the timeline's `last_seq`, and hands each message's ops to `handlers.ops`.
 * When the connection drops, it says it's offline, waits (longer after each failure in a row), and connects again
 * with `Last-Event-ID`, as a browser's `EventSource` would. The server pings every 15 seconds, so a connection that
 * stays quiet for longer than `idle` counts as dropped too: a proxy or a network can stall it without closing it.
 * The server ends a stream with a last message: `restart`,
 * when the stream reached its age or the log no longer reaches back to where it was (`handlers.resync` loads the
 * timeline again, so changes to the host's own rules show too, and says where to go on from), or `forbidden` or `gone`
 * (it stops).
 *
 * A stream also ends when the token it was opened with expires (M6 spec §2.8): its client reconnects, and a host's
 * `getHeaders` may still give the old token for a moment. So a 401 on a reconnect is tried again, `unauthorizedRetries`
 * times in a row, waiting as after any failure; a 401 on the first connection ends the stream at once.
 */
import { type ApiClient, refreshesHeaders } from '../api/client';
import { problemFromResponse } from '../api/problem';
import type { LiveOp, LiveOps, LivePluginOp, Problem } from '../api/types';
import { readEvents } from './sse';

/** Why a stream stopped for good: the user may no longer view the workspace, it was deleted, or connecting failed. */
export type StreamEnding = 'forbidden' | 'gone' | 'failed';

export interface StreamHandlers {
  /** One message's ops, with the seq of the event they come from: hand them to `TimelineController.apply`. */
  ops(seq: number, ops: LiveOp[]): void;
  /**
   * A plugin's own event in the workspace (M12 spec §4.7), one call for each, after `ops` had its message (`ops` gets
   * it too, for the seq; the timeline skips it). Look at its `type`: an installed plugin's you don't know may come.
   * What happened while the stream was down comes as well, except after a `resync`: read again then.
   */
  onPlugin?(op: LivePluginOp): void;
  /** Whether the stream is connected: false while it's down and tries again (show "offline"). */
  status?(online: boolean): void;
  /**
   * The stream restarted (M3 spec §6.5): load the timeline again and return its `last_seq`, which the stream goes on
   * after. It may wait, e.g. until the user is done with a bar; the stream is closed meanwhile. A rejection counts as
   * a failure to connect: it tries again later, from where it was.
   */
  resync(): Promise<number>;
  /** The stream stopped for good; for `failed`, the problem connecting gave. */
  end?(ending: StreamEnding, problem?: Problem): void;
}

export interface SubscribeOptions {
  /** The seq to go on after: the timeline's `last_seq`. Left out: from now. */
  after?: number;
  /** Ends the stream. */
  signal?: AbortSignal;
  /** Milliseconds to wait before connecting again after the `attempt`th failure in a row (1, 2, …). */
  backoff?: (attempt: number) => number;
  /** Milliseconds without a message, or without an answer to connecting, after which a connection counts as dropped. */
  idle?: number;
  /**
   * How many 401s in a row a reconnect tries again after (M6 spec §2.8). Default: 3 for a client made with
   * `getHeaders`, whose next request may carry a fresh token; else 0, as the next one would send the same.
   */
  unauthorizedRetries?: number;
}

/** Three of the server's pings, 15 seconds apart. */
const IDLE = 45_000;

/** 1, 2, 4, … up to 30 seconds after each failure in a row, each between half and all of that, so clients spread. */
export function retryDelay(attempt: number): number {
  const most = Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1));
  return most / 2 + Math.random() * (most / 2);
}

/** What one connection came to. */
type Outcome =
  | { kind: 'dropped' }
  | { kind: 'resync' }
  | { kind: 'unauthorized'; problem: Problem }
  | { kind: 'ended'; ending: StreamEnding; problem?: Problem };

const ENDINGS: Record<number, StreamEnding> = { 403: 'forbidden', 404: 'gone' };

/** Follows the workspace's stream until `signal` aborts or the stream ends for good. */
export async function subscribe(
  client: ApiClient,
  workspaceId: string,
  handlers: StreamHandlers,
  options: SubscribeOptions = {},
): Promise<void> {
  const { signal } = options;
  const backoff = options.backoff ?? retryDelay;
  const idle = options.idle ?? IDLE;
  const retries = options.unauthorizedRetries ?? (refreshesHeaders(client) ? 3 : 0);
  const where = { after: options.after, resume: false, heard: false };
  let failures = 0;
  let answered = false; // a connection was answered: a 401 now means the credentials changed, not that there are none
  let refused = 0; // 401s in a row since
  let online: boolean | undefined;
  const say = (now: boolean) => {
    if (online === now) return;
    online = now;
    guard(() => handlers.status?.(now));
  };
  while (!signal?.aborted) {
    where.heard = false;
    const connection = new AbortController(); // ends this connection: when `signal` aborts, it's quiet, or it's over
    const close = () => connection.abort();
    signal?.addEventListener('abort', close, { once: true });
    const quiet = watchdog(idle, close);
    let outcome: Outcome;
    try {
      const connected = () => {
        answered = true;
        refused = 0;
        say(true);
      };
      outcome = await follow(client, workspaceId, handlers, where, connection.signal, connected, quiet.reset);
    } catch {
      outcome = { kind: 'dropped' };
    } finally {
      quiet.stop();
      signal?.removeEventListener('abort', close);
      close();
    }
    if (signal?.aborted) return;
    if (outcome.kind === 'unauthorized' && (!answered || refused >= retries)) {
      const { problem } = outcome;
      guard(() => handlers.end?.('failed', problem));
      return;
    }
    if (outcome.kind === 'unauthorized') refused += 1;
    if (outcome.kind === 'ended') {
      guard(() => handlers.end?.(outcome.ending, outcome.problem));
      return;
    }
    if (where.heard) failures = 0;
    if (outcome.kind === 'resync') {
      try {
        where.after = await handlers.resync();
        where.resume = false;
        continue;
      } catch {
        // as if the connection dropped: it hears `restart` again where it was, and resyncs then
      }
    }
    where.resume = true;
    failures += 1;
    say(false);
    await sleep(backoff(failures), signal);
  }
}

/** One connection: its messages, up to how it ends. `alive` is told of the answer and of each message. */
async function follow(
  client: ApiClient,
  workspaceId: string,
  handlers: StreamHandlers,
  where: { after: number | undefined; resume: boolean; heard: boolean },
  signal: AbortSignal,
  connected: () => void,
  alive: () => void,
): Promise<Outcome> {
  const { after, resume } = where;
  const answer = await client.GET('/v1/workspaces/{workspace_id}/stream', {
    params: {
      path: { workspace_id: workspaceId },
      ...(after === undefined ? {} : resume ? { header: { 'Last-Event-ID': after } } : { query: { after } }),
    },
    parseAs: 'stream',
    signal,
  });
  const { response } = answer;
  if (!response.ok || !answer.data) {
    const status = response.status;
    if (status >= 500 || status === 408 || status === 429) return { kind: 'dropped' };
    if (status === 401) return { kind: 'unauthorized', problem: problemFromResponse(response, answer.error) };
    return { kind: 'ended', ending: ENDINGS[status] ?? 'failed', problem: problemFromResponse(response, answer.error) };
  }
  alive();
  connected();
  for await (const message of readEvents(answer.data)) {
    alive();
    where.heard = true;
    if (message.id !== undefined && /^\d+$/.test(message.id)) where.after = Number(message.id);
    if (message.event === 'message' && where.after !== undefined) {
      const seq = where.after;
      const { ops } = JSON.parse(message.data) as LiveOps;
      guard(() => handlers.ops(seq, ops));
      for (const op of ops) if (op.op === 'plugin') guard(() => handlers.onPlugin?.(op));
    } else if (message.event === 'restart') {
      return { kind: 'resync' }; // its age, or a position the log no longer holds: either way, load again
    } else if (message.event === 'forbidden' || message.event === 'gone') {
      return { kind: 'ended', ending: message.event };
    }
  }
  return { kind: 'dropped' };
}

/** Calls `expire` once `ms` pass without a `reset`, until `stop`. */
function watchdog(ms: number, expire: () => void): { reset: () => void; stop: () => void } {
  let timer = setTimeout(expire, ms);
  return {
    reset: () => {
      clearTimeout(timer);
      timer = setTimeout(expire, ms);
    },
    stop: () => clearTimeout(timer),
  };
}

/** A handler that throws is the host's bug: it's logged, and the stream goes on. */
function guard(call: () => void): void {
  try {
    call();
  } catch (error) {
    console.error(error);
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
