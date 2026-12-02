import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import type { Booking } from '../src/api/types';
import { TimelineController } from '../src/timeline/controller';
import { B1, booking, fakeFetch, jsonResponse, problem, R1, R2, R3, TYPE, timeline, WS } from './fixtures';

const FROM = new Date('2026-12-14T00:00:00Z');
const TO = new Date('2026-12-15T00:00:00Z');

function written(b: Booking, warnings: unknown[] = []) {
  return jsonResponse({ ...b, warnings }, 200, { etag: `"${b.version}"` });
}

async function loaded(handler: (request: Request) => Response | Promise<Response>) {
  const server = fakeFetch((request) =>
    request.url.includes('/timeline') ? jsonResponse(timeline()) : handler(request),
  );
  const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
  const controller = new TimelineController({ client, workspaceId: WS });
  await controller.load(FROM, TO);
  return { controller, requests: server.requests };
}

describe('TimelineController', () => {
  it('loads the timeline for a window and maps it', async () => {
    const { controller, requests } = await loaded(() => jsonResponse({}));
    const url = new URL(requests[0]?.url ?? '');
    expect(url.pathname).toBe(`/scheduler/v1/workspaces/${WS}/timeline`);
    expect(url.searchParams.get('from')).toBe('2026-12-14T00:00:00.000Z');
    expect(url.searchParams.get('to')).toBe('2026-12-15T00:00:00.000Z');
    expect(controller.known(B1)?.version).toBe(3);
  });

  it('sends If-Match with the version it knows, and remembers the new one', async () => {
    const { controller, requests } = await loaded(async (request) => {
      const patch = await request.json();
      const version = request.headers.get('if-match') === '"3"' ? 4 : 5;
      return written(booking({ ...patch, version }), [{ code: 'booking.over_capacity', params: {} }]);
    });
    const first = await controller.update(B1, { end: '2026-12-14T12:00:00Z' });
    expect(first).toMatchObject({ ok: true, booking: { version: 4, end: '2026-12-14T12:00:00Z' } });
    expect(first.ok && first.warnings).toEqual([{ code: 'booking.over_capacity', params: {} }]);
    expect(requests[1]?.method).toBe('PATCH');
    expect(requests[1]?.headers.get('if-match')).toBe('"3"');
    expect(requests[1]?.headers.get('content-type')).toBe('application/json');
    await controller.update(B1, { end: '2026-12-14T13:00:00Z' });
    expect(requests[2]?.headers.get('if-match')).toBe('"4"');
  });

  it('asks for a reload after 412', async () => {
    const { controller } = await loaded(() => jsonResponse(problem(412, 'booking.stale'), 412));
    expect(await controller.update(B1, { end: '2026-12-14T12:00:00Z' })).toEqual({
      ok: false,
      problem: problem(412, 'booking.stale'),
      reload: true,
    });
  });

  it('returns conflicts and validation problems without a reload', async () => {
    const conflict = problem(409, 'booking.conflict', { conflicts: [] });
    const { controller, requests } = await loaded(() => jsonResponse(conflict, 409));
    const input = { booking_type_id: TYPE, start: '2026-12-14T09:00:00Z', end: '2026-12-14T10:00:00Z' };
    const result = await controller.create({ ...input, resources: [{ resource_id: R1 }] });
    expect(result).toEqual({ ok: false, problem: conflict, reload: false });
    expect(requests[1]?.method).toBe('POST');
    expect(await requests[1]?.json()).toEqual({ ...input, resources: [{ resource_id: R1 }] });
  });

  it('moves one resource of a booking and keeps the others with their amounts', async () => {
    const { controller, requests } = await loaded(async (request) => written(booking({ ...(await request.json()) })));
    const result = await controller.move(B1, {
      start: new Date('2026-12-14T10:00:00Z'),
      end: new Date('2026-12-14T12:00:00Z'),
      fromResourceId: R2,
      toResourceId: R3,
    });
    expect(result.ok).toBe(true);
    expect(await requests[1]?.json()).toEqual({
      start: '2026-12-14T10:00:00.000Z',
      end: '2026-12-14T12:00:00.000Z',
      resources: [
        { resource_id: R1, amount: null },
        { resource_id: R3, amount: 50 },
      ],
    });
  });

  it('never sends a duplicate resource: dropping on a resource already in the booking fails locally', async () => {
    const { controller, requests } = await loaded(() => jsonResponse({}));
    const result = await controller.move(B1, { fromResourceId: R2, toResourceId: R1 });
    expect(result).toMatchObject({ ok: false, reload: false, problem: { code: 'booking.duplicate_resource' } });
    const doubled = await controller.create({
      booking_type_id: TYPE,
      start: '2026-12-14T09:00:00Z',
      end: '2026-12-14T10:00:00Z',
      resources: [{ resource_id: R1 }, { resource_id: R1 }],
    });
    expect(doubled).toMatchObject({ ok: false, problem: { code: 'booking.duplicate_resource' } });
    expect(requests).toHaveLength(1);
  });

  it('deletes with If-Match and forgets the booking', async () => {
    const { controller, requests } = await loaded(() => new Response(null, { status: 204 }));
    expect(await controller.remove(B1)).toEqual({ ok: true, id: B1 });
    expect(requests[1]?.method).toBe('DELETE');
    expect(requests[1]?.headers.get('if-match')).toBe('"3"');
    expect(controller.known(B1)).toBeUndefined();
  });

  it('turns network failures and non-problem errors into problems', async () => {
    const down = await loaded(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await down.controller.remove(B1)).toMatchObject({
      ok: false,
      reload: false,
      problem: { code: 'network.error', status: 0 },
    });
    const proxy = await loaded(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await proxy.controller.update(B1, { end: '2026-12-14T12:00:00Z' })).toMatchObject({
      ok: false,
      problem: { code: 'http.error', status: 502, params: { status: 502 } },
    });
  });

  it('throws a ProblemError when the timeline cannot be loaded', async () => {
    const server = fakeFetch(() => jsonResponse(problem(404, 'not_found'), 404));
    const controller = new TimelineController({
      client: createApiClient({ baseUrl: 'https://host.test/scheduler', fetch: server.fetch }),
      workspaceId: WS,
    });
    await expect(controller.load(FROM, TO)).rejects.toMatchObject({
      name: 'ProblemError',
      problem: { code: 'not_found' },
    });
  });

  it("knows the workspace's booking types after loading, for the editor", async () => {
    const { controller } = await loaded(() => jsonResponse({}));
    expect(controller.bookingTypes.map((type) => [type.id, type.name])).toEqual([[TYPE, 'Instrument time']]);
  });

  it('gives the rows of one booking, for updating the stores after an edit', async () => {
    const { controller } = await loaded(() => jsonResponse({}));
    const rows = controller.rowsFor(booking({ resources: [{ resource_id: R3, amount: null }] }));
    expect(rows.event).toMatchObject({ id: B1, name: 'Instrument time' });
    expect(rows.assignments).toEqual([{ id: `${B1}:${R3}`, eventId: B1, resourceId: R3, amount: null }]);
  });
});

describe('createApiClient', () => {
  it('adds the host headers to every request and sends cookies for the same origin', async () => {
    const server = fakeFetch(() => jsonResponse({ items: [], next_cursor: null }));
    const client = createApiClient({
      baseUrl: 'https://host.test/scheduler',
      fetch: server.fetch,
      getHeaders: async () => ({ Authorization: 'Bearer token-1' }),
    });
    await client.GET('/v1/workspaces');
    expect(server.requests[0]?.headers.get('authorization')).toBe('Bearer token-1');
    expect(server.requests[0]?.credentials).toBe('same-origin');
    expect(new URL(server.requests[0]?.url ?? '', 'https://host.test').pathname).toBe('/scheduler/v1/workspaces');
  });
});
