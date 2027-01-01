/** Plugins' own events on the stream (M12 spec §4.7): `onPlugin` hears of them, and the timeline leaves them alone. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/api/client';
import type { LiveOp, LivePluginOp } from '../src/index';
import { type StreamHandlers, subscribe } from '../src/live/subscribe';
import { TimelineController } from '../src/timeline/controller';
import { B1, booking, fakeFetch, jsonResponse, timeline, WS } from './fixtures';

const CHANGED: LivePluginOp = {
  op: 'plugin',
  type: 'plans.plan_changed',
  subject_id: '0193a0a0-0000-7000-8000-0000000000e1',
  data: { revision: 7, by: 'alice', done: true, note: null },
};
const NOTED: LivePluginOp = { ...CHANGED, type: 'plans.noted', data: {} };
const ROLE: LiveOp = { op: 'reload', reason: 'role_assignment' };
/** What a server newer than this package may send. */
const UNKNOWN = { op: 'later', anything: [1, 2] } as unknown as LiveOp;

/** Follows a stream that sends each of `messages`, from seq 1 on, and then that the workspace is gone. */
async function follow(messages: LiveOp[][], handlers: Partial<StreamHandlers>): Promise<void> {
  const frames = messages.map((ops, index) => `id: ${index + 1}\ndata: ${JSON.stringify({ ops })}\n\n`);
  const body = `${frames.join('')}event: gone\ndata: {}\n\n`;
  const answer = () => new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: fakeFetch(answer).fetch });
  await subscribe(client, WS, { ops: () => {}, resync: async () => 0, ...handlers }, { after: 0 });
}

async function loaded(): Promise<TimelineController> {
  const server = fakeFetch(() => jsonResponse({ ...timeline(), last_seq: 10 }));
  const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
  const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
  await controller.load(new Date('2026-12-14T00:00:00Z'), new Date('2026-12-15T00:00:00Z'));
  return controller;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("plugins' events on the stream", () => {
  it('reach onPlugin one by one, in their order, and no other op does', async () => {
    const heard: LivePluginOp[] = [];
    await follow([[CHANGED, ROLE, NOTED], [UNKNOWN], [CHANGED]], { onPlugin: (op) => heard.push(op) });
    expect(heard).toEqual([CHANGED, NOTED, CHANGED]);
  });

  it('stay in the message `ops` gets, whose seq the timeline goes on from', async () => {
    const seen: [number, LiveOp[]][] = [];
    await follow([[CHANGED, ROLE], [NOTED]], { ops: (seq, ops) => seen.push([seq, ops]) });
    expect(seen).toEqual([
      [1, [CHANGED, ROLE]],
      [2, [NOTED]],
    ]);
  });

  it('go on after a handler that throws, which is logged', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const heard: string[] = [];
    const onPlugin = (op: LivePluginOp) => {
      heard.push(op.type);
      if (op.type === CHANGED.type) throw new Error('the page is broken');
    };
    await follow([[CHANGED, NOTED], [NOTED]], { onPlugin });
    expect(heard).toEqual(['plans.plan_changed', 'plans.noted', 'plans.noted']);
    expect(logged).toHaveBeenCalledOnce();
  });
});

describe('the timeline', () => {
  it.each([
    ["a plugin's", CHANGED],
    ['an unknown', UNKNOWN],
  ])('skips %s op, takes the others of its message, and goes on after it', async (_, op) => {
    const controller = await loaded();
    expect(controller.apply(11, [op])).toEqual({ put: [], remove: [], reload: [] });
    expect(controller.lastSeq).toBe(11);
    const change = controller.apply(12, [op, { op: 'booking', booking: booking({ version: 4 }), allowed: [] }, ROLE]);
    expect(change.reload).toEqual(['role_assignment']);
    expect(controller.known(B1)?.version).toBe(4);
  });
});
