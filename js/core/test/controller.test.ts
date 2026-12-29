import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/api/client';
import type { Booking, BookingAction, BookingType, LiveOp } from '../src/api/types';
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
  const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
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

  it('keeps what it has when a load on its way is dropped', async () => {
    const other = timeline();
    const answers = [timeline(), { ...other, bookings: [] }, { ...other, bookings: [] }];
    const server = fakeFetch(() => jsonResponse(answers.shift()));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO);
    const dropped = controller.load(TO, new Date('2026-12-16T00:00:00Z'));
    controller.dropLoad();
    await dropped;
    expect(controller.known(B1)?.version).toBe(3);
    await controller.load(TO, new Date('2026-12-16T00:00:00Z'));
    expect(controller.known(B1)).toBeUndefined();
  });

  it('knows the workspace as the last load gave it', async () => {
    const server = fakeFetch(() => jsonResponse(timeline()));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    expect(controller.workspace).toBeUndefined();
    await controller.load(FROM, TO);
    expect([controller.workspace?.id, controller.workspace?.name]).toEqual([WS, 'Lab']);
  });

  it('keeps the last read, with the changes since, for a form to use', async () => {
    const server = fakeFetch((request) =>
      request.url.includes('/timeline')
        ? jsonResponse(timeline())
        : written(booking({ version: 4, description: 'Recalibration' })),
    );
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    expect(controller.timeline).toBeUndefined();
    await controller.load(FROM, TO);
    expect(controller.timeline).toMatchObject({ user: { id: 'alice' }, actions: ['book', 'admin'] });
    expect(controller.timeline?.booking_types.map((type) => type.id)).toEqual([TYPE]);
    await controller.update(B1, { description: 'Recalibration' });
    expect(controller.timeline?.bookings).toMatchObject([{ id: B1, version: 4, description: 'Recalibration' }]);
    expect(controller.timeline?.allowed[B1]).toEqual(['update', 'delete', 'cancel']);
  });

  it("asks for holiday names in the language it's given, and else leaves the language to the server", async () => {
    const server = fakeFetch(() => jsonResponse(timeline()));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO, { locale: 'de' });
    await controller.load(FROM, TO);
    const locales = server.requests.map((request) => new URL(request.url).searchParams.get('locale'));
    expect(locales).toEqual(['de', null]);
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

  it('knows whose days a type books: the workspace’s, whatever zone the view shows', async () => {
    const read = timeline();
    const [type] = read.booking_types;
    const types = (['any', 'day', 'half_day'] as const).map((granularity) => ({
      ...type,
      id: granularity,
      granularity,
    }));
    const server = fakeFetch(() =>
      jsonResponse({
        ...read,
        workspace: { ...read.workspace, time_zone: 'Europe/Berlin' },
        booking_types: types,
      }),
    );
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'America/New_York' });
    expect(controller.daysOf('day')).toBeNull();
    await controller.load(FROM, TO);
    // Half a day may stand in the way of whole ones too.
    for (const type of ['day', 'half_day']) expect(controller.daysOf(type)).toEqual({ zone: 'Europe/Berlin' });
    expect([controller.daysOf('any'), controller.daysOf('gone')]).toEqual([null, null]);
  });

  it('keeps what the user may do with a loaded booking; one made since may be changed by its maker', async () => {
    const data = timeline();
    data.allowed = { [B1]: ['cancel'] };
    const server = fakeFetch(() => jsonResponse(data));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO);
    expect(controller.rowsFor(booking({ version: 4 })).event).toMatchObject({ allowed: ['cancel'], readOnly: true });
    expect(controller.rowsFor(booking({ id: 'made-since' })).event).toMatchObject({
      allowed: ['update', 'delete', 'cancel'],
      readOnly: false,
    });
  });

  it('gives a booking made since the same rights in its timeline, with view_private where its type has private fields', async () => {
    const data = timeline();
    const [type] = data.booking_types;
    if (!type) throw new Error('no type');
    const PRIVATE_TYPE = `${TYPE.slice(0, -2)}b2`;
    data.booking_types.push({
      ...type,
      id: PRIVATE_TYPE,
      name: 'Sick leave',
      field_defs: [{ key: 'note', label: 'Note', type: 'text', required: false, private: true, settings: {} }],
    } as never);
    const server = fakeFetch(async (request) =>
      request.url.includes('/timeline')
        ? jsonResponse(data)
        : written(booking({ ...(await request.json()), id: 'made-since', version: 1 })),
    );
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO);
    const input = { start: '2026-12-14T09:00:00Z', end: '2026-12-14T10:00:00Z', resources: [{ resource_id: R1 }] };
    expect((await controller.create({ ...input, booking_type_id: PRIVATE_TYPE })).ok).toBe(true);
    const made = ['update', 'delete', 'cancel', 'view_private'];
    expect(controller.timeline?.allowed['made-since']).toEqual(made); // the form reads its rights from here
    expect(controller.rowsFor(booking({ id: 'made-since', booking_type_id: PRIVATE_TYPE })).event).toMatchObject({
      allowed: made,
    });
    expect(controller.rowsFor(booking({ id: 'made-elsewhere' })).event).toMatchObject({
      allowed: ['update', 'delete', 'cancel'], // no private fields: nothing to see
    });
  });

  it('gives no view_private to a maker whose host hides private fields: the answer leaves out the value sent', async () => {
    const data = timeline();
    const [type] = data.booking_types;
    if (!type) throw new Error('no type');
    const PRIVATE_TYPE = `${TYPE.slice(0, -2)}b2`;
    data.booking_types.push({
      ...type,
      id: PRIVATE_TYPE,
      field_defs: [{ key: 'note', label: 'Note', type: 'text', required: false, private: true, settings: {} }],
    } as never);
    const server = fakeFetch(async (request) => {
      if (request.url.includes('/timeline')) return jsonResponse(data);
      const sent = await request.json();
      return written(booking({ ...sent, fields: {}, id: 'made-since', version: 1 })); // the host's privacy at work
    });
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO);
    const input = { start: '2026-12-14T09:00:00Z', end: '2026-12-14T10:00:00Z', resources: [{ resource_id: R1 }] };
    const made = await controller.create({ ...input, booking_type_id: PRIVATE_TYPE, fields: { note: 'Secret' } });
    expect(made.ok).toBe(true);
    expect(controller.timeline?.allowed['made-since']).toEqual(['update', 'delete', 'cancel']);
  });

  it('gives the rows of one booking, for updating the stores after an edit', async () => {
    const { controller } = await loaded(() => jsonResponse({}));
    const rows = controller.rowsFor(booking({ resources: [{ resource_id: R3, amount: null }] }));
    expect(rows.event).toMatchObject({ id: B1, name: 'Instrument time' });
    expect(rows.assignments).toEqual([{ id: `${B1}:${R3}`, eventId: B1, resourceId: R3, amount: null }]);
  });
});

describe('TimelineController dry runs (M5 spec §4.5)', () => {
  it('checks a new booking without saving it: dry_run, and nothing remembered', async () => {
    const draft = booking({ id: 'b-draft', status: 'requested' });
    const { controller, requests } = await loaded(() => written(draft));
    const before = controller.timeline?.bookings.length;
    const result = await controller.create(
      { booking_type_id: TYPE, resources: [{ resource_id: R1 }], start: draft.start, end: draft.end },
      { dryRun: true },
    );
    expect(result).toMatchObject({ ok: true, booking: { status: 'requested' } });
    expect(new URL(requests[1]?.url ?? '').searchParams.get('dry_run')).toBe('true');
    expect(controller.known('b-draft')).toBeUndefined();
    expect(controller.timeline?.bookings.length).toBe(before);
  });

  it('checks an edit with If-Match and keeps the version it knew', async () => {
    const { controller, requests } = await loaded(() => written(booking({ version: 4, description: 'Draft' })));
    const result = await controller.update(B1, { description: 'Draft' }, { dryRun: true });
    expect(result.ok).toBe(true);
    expect(new URL(requests[1]?.url ?? '').searchParams.get('dry_run')).toBe('true');
    expect(requests[1]?.headers.get('if-match')).toBe('"3"');
    expect(controller.known(B1)?.version).toBe(3);
    expect(controller.timeline?.bookings[0]?.description).not.toBe('Draft');
  });

  it('sends the version an edit is based on, when it’s given one', async () => {
    const { controller, requests } = await loaded(() => written(booking({ version: 4 })));
    await controller.update(B1, { description: 'Saved' }, { version: 2 });
    expect(requests[1]?.headers.get('if-match')).toBe('"2"');
  });

  it('saves without dry_run', async () => {
    const { controller, requests } = await loaded(() => written(booking({ version: 4 })));
    await controller.update(B1, { description: 'Saved' });
    expect(new URL(requests[1]?.url ?? '').searchParams.has('dry_run')).toBe(false);
  });

  it('passes the signal on, so a newer check can cancel an older one', async () => {
    const { controller, requests } = await loaded(() => written(booking({ version: 4 })));
    const abort = new AbortController();
    const pending = controller.update(B1, { description: 'Draft' }, { dryRun: true, signal: abort.signal });
    abort.abort();
    await pending;
    expect(requests[1]?.signal.aborted).toBe(true);
  });
});

describe('TimelineController statuses', () => {
  const AFTER = { approve: 'confirmed', decline: 'declined', cancel: 'cancelled' } as const;

  it.each(['approve', 'decline', 'cancel'] as const)(
    '%s posts to its own route with If-Match, and sends a body only with a comment',
    async (action) => {
      const { controller, requests } = await loaded(() => jsonResponse(booking({ status: AFTER[action], version: 4 })));
      await controller[action](B1);
      expect(requests[1]?.method).toBe('POST');
      expect(new URL(requests[1]?.url ?? '').pathname).toBe(`/scheduler/v1/bookings/${B1}/${action}`);
      expect(requests[1]?.headers.get('if-match')).toBe('"3"');
      expect(requests[1]?.headers.get('content-type')).toBeNull();
      expect(await requests[1]?.text()).toBe('');
      await controller.load(FROM, TO);
      await controller[action](B1, ' \n ');
      expect(await requests[3]?.text()).toBe('');
      await controller.load(FROM, TO);
      await controller[action](B1, ' Enjoy your trip! ');
      expect(requests[5]?.headers.get('if-match')).toBe('"3"');
      expect(requests[5]?.headers.get('content-type')).toBe('application/json');
      expect(await requests[5]?.json()).toEqual({ comment: 'Enjoy your trip!' });
    },
  );

  it('remembers a booking that stays shown, and forgets one that no longer is', async () => {
    const answers = [booking({ status: 'confirmed', version: 4 }), booking({ status: 'cancelled', version: 5 })];
    const { controller, requests } = await loaded(() => jsonResponse(answers.shift()));
    expect(await controller.approve(B1)).toEqual({
      ok: true,
      booking: booking({ status: 'confirmed', version: 4 }),
      shown: true,
    });
    expect(controller.known(B1)).toMatchObject({ status: 'confirmed', version: 4 });
    expect(await controller.cancel(B1, 'Plans changed')).toMatchObject({ ok: true, shown: false });
    expect(requests[2]?.headers.get('if-match')).toBe('"4"');
    expect(controller.known(B1)).toBeUndefined();
  });

  it('forgets a declined booking', async () => {
    const { controller } = await loaded(() => jsonResponse(booking({ status: 'declined', version: 4 })));
    expect(await controller.decline(B1, 'Not this week')).toMatchObject({
      ok: true,
      booking: { status: 'declined' },
      shown: false,
    });
    expect(controller.known(B1)).toBeUndefined();
  });

  it.each([
    [403, 'forbidden', false],
    [409, 'booking.invalid_transition', false],
    [412, 'booking.stale', true],
  ] as const)('returns a %i problem, with a reload only when the view is out of date', async (status, code, reload) => {
    const { controller } = await loaded(() => jsonResponse(problem(status, code), status));
    expect(await controller.approve(B1, 'Fine')).toEqual({ ok: false, problem: problem(status, code), reload });
    expect(controller.known(B1)?.version).toBe(3);
  });

  it('turns a network failure into a problem', async () => {
    const { controller } = await loaded(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await controller.cancel(B1)).toMatchObject({ ok: false, reload: false, problem: { code: 'network.error' } });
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

describe('TimelineController in a display zone', () => {
  /** A Berlin workspace whose type has 30-minute steps, with a booking from 09:00 to 11:00 in Berlin. */
  function berlin(start = '2026-12-14T08:00:00Z', end = '2026-12-14T10:00:00Z') {
    const data = timeline();
    data.workspace.time_zone = 'Europe/Berlin';
    data.booking_types = data.booking_types.map((type) => ({
      ...type,
      granularity: 'minute' as const,
      minute_step: 30,
    }));
    data.bookings = [booking({ start, end })];
    return data;
  }

  async function shown(timeZone: string | null, data = berlin()) {
    const server = fakeFetch(async (request) =>
      request.url.includes('/timeline') ? jsonResponse(data) : written(booking({ ...(await request.json()) })),
    );
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone });
    const loaded = await controller.load(new Date(2026, 11, 14), new Date(2026, 11, 15));
    return { controller, loaded, requests: server.requests };
  }

  function window(request: Request | undefined): [string | null, string | null] {
    const url = new URL(request?.url ?? '');
    return [url.searchParams.get('from'), url.searchParams.get('to')];
  }

  it('asks for the display zone’s days and shows its wall clock', async () => {
    const { controller, loaded, requests } = await shown('Asia/Kolkata');
    expect([controller.zone, controller.workspaceZone]).toEqual(['Asia/Kolkata', 'Europe/Berlin']);
    expect(window(requests[0])).toEqual(['2026-12-13T18:30:00.000Z', '2026-12-14T18:30:00.000Z']);
    expect(loaded.events.find((row) => row.id === B1)?.startDate).toEqual(new Date(2026, 11, 14, 13, 30));
    expect(controller.rowsFor(booking({ start: '2026-12-14T09:00:00Z' })).event.startDate).toEqual(
      new Date(2026, 11, 14, 14, 30),
    );
  });

  it('converts between the display zone’s wall clock and UTC, for the editor', async () => {
    const { controller } = await shown('Asia/Kolkata');
    expect(controller.toDisplay(new Date('2026-12-14T08:00:00Z'))).toEqual(new Date(2026, 11, 14, 13, 30));
    expect(controller.fromDisplay(new Date(2026, 11, 14, 13, 30)).toISOString()).toBe('2026-12-14T08:00:00.000Z');
  });

  it('widens the first window by the widest gap between two zones while the zone is the workspace’s, unknown', async () => {
    const { controller, requests } = await shown(null);
    expect(window(requests[0])).toEqual(['2026-12-12T22:00:00.000Z', '2026-12-16T02:00:00.000Z']);
    expect(controller.zone).toBe('Europe/Berlin');
    await controller.load(new Date(2026, 11, 14), new Date(2026, 11, 15));
    expect(window(requests[1])).toEqual(['2026-12-13T23:00:00.000Z', '2026-12-14T23:00:00.000Z']);
  });

  it('moves a booking to the UTC times of its type’s grid in the workspace’s zone', async () => {
    const { controller, requests } = await shown('Asia/Kolkata');
    // Dragged 20 minutes later as seen in Kolkata: 09:20-11:20 in Berlin, which the grid makes 09:30-11:30.
    const result = await controller.move(B1, {
      start: new Date(2026, 11, 14, 13, 50),
      end: new Date(2026, 11, 14, 15, 50),
    });
    expect(result.ok).toBe(true);
    expect(await requests[1]?.json()).toEqual({ start: '2026-12-14T08:30:00.000Z', end: '2026-12-14T10:30:00.000Z' });
  });

  it('keeps an endpoint the edit didn’t move exactly as it was', async () => {
    const { controller, requests } = await shown('Asia/Kolkata');
    await controller.move(B1, { start: new Date(2026, 11, 14, 13, 30), end: new Date(2026, 11, 14, 16, 5) });
    expect(await requests[1]?.json()).toEqual({ start: '2026-12-14T08:00:00.000Z', end: '2026-12-14T10:30:00.000Z' });
  });

  it('keeps the second of a repeated time when only the other endpoint moves', async () => {
    // Berlin, 2027-10-31: the booking starts at the second 02:30 (01:30Z); its end is dragged to 05:00.
    const { controller, requests } = await shown(
      'Europe/Berlin',
      berlin('2027-10-31T01:30:00Z', '2027-10-31T03:00:00Z'),
    );
    await controller.move(B1, { start: new Date(2027, 9, 31, 2, 30), end: new Date(2027, 9, 31, 5) });
    expect(await requests[1]?.json()).toEqual({ start: '2027-10-31T01:30:00.000Z', end: '2027-10-31T04:00:00.000Z' });
  });
});

describe('TimelineController’s moved times', () => {
  it('are those a move sends, the untouched end as it is; none for a booking it doesn’t hold', async () => {
    const data = timeline();
    data.workspace.time_zone = 'Europe/Berlin';
    data.booking_types = data.booking_types.map((type) => ({
      ...type,
      granularity: 'minute' as const,
      minute_step: 30,
    }));
    data.bookings = [booking({ start: '2026-12-14T08:00:00Z', end: '2026-12-14T10:00:00Z' })];
    const server = fakeFetch(async () => jsonResponse(data));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'Europe/Berlin' });
    await controller.load(new Date(2026, 11, 14), new Date(2026, 11, 15));
    const iso = (times?: { start: Date; end: Date }) => times && [times.start.toISOString(), times.end.toISOString()];
    const both = { start: new Date(2026, 11, 14, 9, 40), end: new Date(2026, 11, 14, 11, 40) };
    expect(iso(controller.movedTimes(B1, both))).toEqual(['2026-12-14T08:30:00.000Z', '2026-12-14T10:30:00.000Z']);
    expect(iso(controller.movedTimes(B1, { end: new Date(2026, 11, 14, 12) }))).toEqual([
      '2026-12-14T08:00:00.000Z',
      '2026-12-14T11:00:00.000Z',
    ]);
    expect(controller.movedTimes('b-elsewhere', both)).toBeUndefined();
  });
});

describe('TimelineController’s end of a dragged booking', () => {
  async function dragged(start: string, end: string, timeZone = 'Europe/Berlin') {
    const data = timeline();
    data.workspace.time_zone = 'Europe/Berlin';
    data.bookings = [booking({ start, end })];
    const server = fakeFetch(async () => jsonResponse(data));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone });
    await controller.load(new Date(2027, 2, 22), new Date(2027, 2, 29));
    return controller;
  }

  it('keeps its time of day where the clocks change in between, forward and back', async () => {
    // Berlin, 2027: forward on March 28, back on October 31. From 10:00 to 11:00 the next day.
    const spring = await dragged('2027-03-22T09:00:00Z', '2027-03-23T10:00:00Z');
    expect(spring.draggedEnd(B1, new Date(2027, 2, 27, 10))).toEqual(new Date(2027, 2, 28, 11));
    const autumn = await dragged('2027-10-25T08:00:00Z', '2027-10-26T09:00:00Z');
    expect(autumn.draggedEnd(B1, new Date(2027, 9, 30, 10))).toEqual(new Date(2027, 9, 31, 11));
  });

  it('goes by the workspace’s clock also where another zone is shown', async () => {
    // From 10:00 to 11:00 the next day in Berlin, seen in New York, which changes on March 14: Berlin on March 28.
    const early = await dragged('2027-03-10T09:00:00Z', '2027-03-11T10:00:00Z', 'America/New_York');
    const overTheirs = early.draggedEnd(B1, new Date(2027, 2, 13, 4)) as Date;
    expect(overTheirs).toEqual(new Date(2027, 2, 14, 6));
    expect(early.fromDisplay(overTheirs).toISOString()).toBe('2027-03-14T10:00:00.000Z'); // 11:00 in Berlin
    const late = await dragged('2027-03-22T09:00:00Z', '2027-03-23T10:00:00Z', 'America/New_York');
    const overOurs = late.draggedEnd(B1, new Date(2027, 2, 27, 5)) as Date;
    expect(overOurs).toEqual(new Date(2027, 2, 28, 5));
    expect(late.fromDisplay(overOurs).toISOString()).toBe('2027-03-28T09:00:00.000Z'); // 11:00 in Berlin
  });

  it('keeps the length where the clock would end it no later than it starts', async () => {
    // October 31, from the first 02:30 to the second 02:15: 45 minutes.
    const controller = await dragged('2027-10-31T00:30:00Z', '2027-10-31T01:15:00Z');
    expect(controller.draggedEnd(B1, new Date(2027, 10, 2, 2, 30))).toEqual(new Date(2027, 10, 2, 3, 15));
  });

  it('keeps the length in the hour the clocks skip', async () => {
    // From 02:30 to 03:00, dragged into the skipped hour of March 28: a browser elsewhere can show it there.
    const controller = await dragged('2027-03-22T01:30:00Z', '2027-03-22T02:00:00Z');
    const start = new Date(2027, 2, 28, 2, 30);
    const end = controller.draggedEnd(B1, start) as Date;
    expect(controller.fromDisplay(end).getTime() - controller.fromDisplay(start).getTime()).toBe(30 * 60_000);
  });

  it('is where it was when the start is, and unknown for a booking that isn’t loaded', async () => {
    const controller = await dragged('2027-03-22T09:00:00Z', '2027-03-23T10:00:00Z');
    expect(controller.draggedEnd(B1, new Date(2027, 2, 22, 10))).toEqual(new Date(2027, 2, 23, 11));
    expect(controller.draggedEnd('b-elsewhere', new Date(2027, 2, 22, 10))).toBeUndefined();
  });
});

describe('TimelineController times to send', () => {
  async function berlin() {
    const data = timeline();
    data.workspace.time_zone = 'Europe/Berlin';
    data.booking_types = data.booking_types.map((type) => ({
      ...type,
      granularity: 'minute' as const,
      minute_step: 30,
    }));
    const lab = data.booking_types[0] as BookingType;
    data.booking_types.push({ ...lab, id: 'free', name: 'Free', granularity: 'any', minute_step: 1 });
    data.bookings = [booking({ start: '2026-12-14T08:00:00Z', end: '2026-12-14T10:00:00Z' })];
    const server = fakeFetch(async () => jsonResponse(data));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'Asia/Kolkata' });
    await controller.load(new Date(2026, 11, 14), new Date(2026, 11, 15));
    return { controller, requests: server.requests, known: data.bookings[0] };
  }

  const iso = ({ start, end }: { start: Date; end: Date }) => [start.toISOString(), end.toISOString()];

  it('aligns both times of a new booking to its type’s grid in the workspace’s zone', async () => {
    const { controller } = await berlin();
    // 13:40–15:50 in Kolkata is 09:10–11:20 in Berlin.
    const times = controller.timesToSend(TYPE, new Date(2026, 11, 14, 13, 40), new Date(2026, 11, 14, 15, 50));
    expect(iso(times)).toEqual(['2026-12-14T08:00:00.000Z', '2026-12-14T10:30:00.000Z']);
    expect(iso(controller.timesToSend('free', new Date(2026, 11, 14, 13, 40), new Date(2026, 11, 14, 15, 50)))).toEqual(
      ['2026-12-14T08:10:00.000Z', '2026-12-14T10:20:00.000Z'],
    );
  });

  it('keeps the times of a known booking that the edit leaves where they were, and aligns the others', async () => {
    const { controller, known } = await berlin();
    const kept = controller.timesToSend(TYPE, new Date(2026, 11, 14, 13, 30), new Date(2026, 11, 14, 16, 5), known);
    expect(iso(kept)).toEqual(['2026-12-14T08:00:00.000Z', '2026-12-14T10:30:00.000Z']);
  });

  it('aligns both times of a known booking that changes to a type with a grid', async () => {
    const { controller, known } = await berlin();
    const offGrid = { ...(known as Booking), booking_type_id: 'free', start: '2026-12-14T08:10:00Z' };
    const times = controller.timesToSend(TYPE, new Date(2026, 11, 14, 13, 40), new Date(2026, 11, 14, 15, 30), offGrid);
    expect(iso(times)).toEqual(['2026-12-14T08:00:00.000Z', '2026-12-14T10:00:00.000Z']);
  });
});

describe('TimelineController window', () => {
  it('never asks for more than 400 days, even when the clocks change in between', async () => {
    const data = timeline();
    const server = fakeFetch(async () => jsonResponse(data));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'Europe/Berlin' });
    // 400 days of the browser's clock (UTC here) from summer time to winter time in Berlin: one hour longer there.
    const from = new Date(2026, 9, 1);
    await controller.load(from, new Date(from.getTime() + 400 * 86_400_000));
    const url = new URL(server.requests[0]?.url ?? '');
    const [start, end] = [Date.parse(url.searchParams.get('from') ?? ''), Date.parse(url.searchParams.get('to') ?? '')];
    expect(end - start).toBeLessThanOrEqual(400 * 86_400_000);
    expect(new Date(start).toISOString()).toBe('2026-09-30T22:00:00.000Z');
  });
});

describe('TimelineController: live changes (M3 spec §6.6)', () => {
  const B2 = '0193a0a0-0000-7000-8000-0000000000d2';
  const ELSEWHERE = '0193a0a0-0000-7000-8000-0000000000c9';
  const TEAM = '0193a0a0-0000-7000-8000-000000000002';
  const MEETING = '0193a0a0-0000-7000-8000-0000000000b2';
  const NOTHING = { put: [], remove: [], reload: [] };

  function shown(b: Booking, allowed: BookingAction[] = ['update']): LiveOp {
    return { op: 'booking', booking: b, allowed };
  }

  /** A controller that loaded a timeline with `last_seq` 10; later loads answer what `next` gives. */
  async function live(next?: () => Promise<Response>) {
    let loads = 0;
    const server = fakeFetch((request) => {
      if (request.url.includes('/timeline')) {
        loads += 1;
        return loads === 1 || !next ? jsonResponse({ ...timeline(), last_seq: 10 }) : next();
      }
      return new Response(null, { status: 204 });
    });
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO);
    return controller;
  }

  it('applies nothing before its first load', () => {
    const client = createApiClient({
      baseUrl: 'https://example.test/scheduler/',
      fetch: fakeFetch(() => jsonResponse({})).fetch,
    });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    expect(controller.lastSeq).toBeUndefined();
    expect(controller.apply(1, [shown(booking())])).toEqual(NOTHING);
  });

  it('skips what the timeline holds already: the changes up to its last_seq, and those it applied', async () => {
    const controller = await live();
    expect(controller.lastSeq).toBe(10);
    expect(controller.apply(10, [shown(booking({ version: 9 }))])).toEqual(NOTHING);
    expect(controller.known(B1)?.version).toBe(3);
    const change = controller.apply(11, [shown(booking({ version: 4, description: 'Recalibration' }), ['approve'])]);
    expect(change.put.map(({ event }) => event)).toMatchObject([
      { id: B1, version: 4, description: 'Recalibration', allowed: ['approve'], readOnly: true },
    ]);
    expect(change.put[0]?.assignments.map((row) => row.resourceId)).toEqual([R1, R2]);
    expect(controller.lastSeq).toBe(11);
    expect(controller.known(B1)?.version).toBe(4);
    expect(controller.apply(11, [shown(booking({ version: 5 }))])).toEqual(NOTHING);
  });

  it('keeps a later version it holds; the same version tells what the user may do now', async () => {
    const controller = await live();
    expect(controller.apply(11, [shown(booking({ version: 2 }))])).toEqual(NOTHING);
    const same = controller.apply(12, [shown(booking({ version: 3 }), ['update', 'approve'])]);
    expect(same.put.map(({ event }) => event.allowed)).toEqual([['update', 'approve']]);
    expect(controller.rowsFor(booking()).event.allowed).toEqual(['update', 'approve']);
  });

  it('takes out a booking that is removed, no longer shows, or leaves the loaded window', async () => {
    for (const op of [
      { op: 'booking_removed', id: B1 } as const,
      shown(booking({ version: 4, status: 'cancelled' })),
      shown(booking({ version: 4, start: '2026-12-20T09:00:00Z', end: '2026-12-20T10:00:00Z' })),
    ]) {
      const controller = await live();
      expect(controller.apply(11, [op])).toEqual({ ...NOTHING, remove: [B1] });
      expect(controller.known(B1)).toBeUndefined();
    }
  });

  it("leaves out a booking outside the loaded window it never showed, and ignores removals of what it doesn't show", async () => {
    const controller = await live();
    const later = booking({ id: B2, version: 1, start: '2026-12-20T09:00:00Z', end: '2026-12-20T10:00:00Z' });
    expect(controller.apply(11, [shown(later)])).toEqual(NOTHING);
    expect(controller.apply(12, [{ op: 'booking_removed', id: B2 }])).toEqual(NOTHING);
    const edge = booking({ id: B2, version: 2, start: '2026-12-13T23:00:00Z', end: '2026-12-14T00:00:00Z' });
    expect(controller.apply(13, [shown(edge)])).toEqual(NOTHING); // it ends where the window starts
    const inside = booking({ id: B2, version: 3, start: '2026-12-13T23:00:00Z', end: '2026-12-14T00:01:00Z' });
    expect(controller.apply(14, [shown(inside)]).put.map(({ event }) => event.id)).toEqual([B2]);
  });

  it('keeps a loan still out from before the window when it changes, as the load does', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); // the window is in the past: late loans show their tails
    try {
      const controller = await live();
      const late = booking({
        id: B2,
        version: 4,
        start: '2026-12-10T09:00:00Z',
        end: '2026-12-11T09:00:00Z',
        checked_out_at: '2026-12-10T09:00:00Z',
        description: 'Commented on',
      });
      expect(controller.apply(11, [shown(late)]).put.map(({ event }) => event.id)).toEqual([B2]);
      expect(controller.knownBookings().map((b) => b.id)).toContain(B2);
      // Back now: it's just a booking from before the window, which the view lets go of.
      const back = { ...late, version: 5, returned_at: '2026-12-20T11:00:00Z' };
      expect(controller.apply(12, [shown(back)])).toEqual({ ...NOTHING, remove: [B2] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves out a loan still out from before a window that hasn’t started yet, as the load does', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
    try {
      const controller = await live();
      const late = booking({
        id: B2,
        version: 4,
        start: '2026-12-10T09:00:00Z',
        end: '2026-12-11T09:00:00Z',
        checked_out_at: '2026-12-10T09:00:00Z',
      });
      expect(controller.apply(11, [shown(late)])).toEqual(NOTHING);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't bring back a booking it let go of with a change from before, but does with a later one", async () => {
    const controller = await live();
    expect((await controller.remove(B1)).ok).toBe(true);
    expect(controller.apply(11, [shown(booking({ version: 3 }))])).toEqual(NOTHING); // the stream lags behind
    expect(controller.apply(12, [{ op: 'booking_removed', id: B1 }])).toEqual(NOTHING);
    const other = await live();
    other.apply(11, [{ op: 'booking_removed', id: B1 }]);
    expect(other.apply(12, [shown(booking({ version: 3 }))])).toEqual(NOTHING);
    expect(other.apply(13, [shown(booking({ version: 5 }))]).put.map(({ event }) => event.version)).toEqual([5]);
  });

  it('puts and takes out private blocks', async () => {
    const controller = await live();
    const block = {
      id: 'p1',
      start: '2026-12-14T13:00:00Z',
      end: '2026-12-14T14:00:00Z',
      resources: [{ resource_id: R1, amount: null }],
      label: 'Away',
    };
    const change = controller.apply(11, [{ op: 'private', block }]);
    expect(change.put.map(({ event }) => event)).toMatchObject([
      { id: 'p1', name: 'Away', kind: 'private', readOnly: true, draggable: false, cls: 'os-private' },
    ]);
    expect(change.put[0]?.assignments).toEqual([{ id: `p1:${R1}`, eventId: 'p1', resourceId: R1, amount: null }]);
    expect(controller.apply(12, [{ op: 'private_removed', id: 'p1' }])).toEqual({ ...NOTHING, remove: ['p1'] });
    expect(controller.apply(13, [{ op: 'private_removed', id: 'p1' }])).toEqual(NOTHING);
  });

  it("puts other workspaces' bookings on this tree's rows only, keeps their later versions, and takes them out", async () => {
    const controller = await live();
    const other = (version: number): LiveOp => ({
      op: 'other',
      booking: booking({
        id: B2,
        version,
        workspace_id: TEAM,
        booking_type_id: MEETING,
        resources: [
          { resource_id: R3, amount: null },
          { resource_id: ELSEWHERE, amount: null },
        ],
      }),
      booking_type: { id: MEETING, workspace_id: TEAM, name: 'Meeting', color: '#0000ff' },
      workspace: { id: TEAM, name: 'Team' },
    });
    const change = controller.apply(11, [other(2)]);
    expect(change.put.map(({ event }) => event)).toMatchObject([
      { id: B2, name: 'Meeting', eventColor: '#0000ff', kind: 'other', workspaceName: 'Team', readOnly: true },
    ]);
    expect(change.put[0]?.assignments.map((row) => row.resourceId)).toEqual([R3]);
    expect(controller.apply(12, [other(1)])).toEqual(NOTHING);
    expect(controller.apply(13, [{ op: 'other_removed', id: B2 }])).toEqual({ ...NOTHING, remove: [B2] });
  });

  it('says why the timeline should load again', async () => {
    const controller = await live();
    const change = controller.apply(11, [
      { op: 'reload', reason: 'busy' },
      { op: 'reload', reason: 'role_assignment' },
    ]);
    expect(change).toEqual({ ...NOTHING, reload: ['busy', 'role_assignment'] });
  });

  it('gives one change per bar: the last one', async () => {
    const controller = await live();
    const change = controller.apply(11, [
      shown(booking({ version: 4 })),
      { op: 'booking_removed', id: B1 },
      shown(booking({ id: B2, version: 1 })),
      shown(booking({ id: B2, version: 2, description: 'Second' })),
    ]);
    expect(change.remove).toEqual([B1]);
    expect(change.put.map(({ event }) => [event.id, event.version])).toEqual([[B2, 2]]);
  });

  it('keeps a held booking as the view shows it, and gives what changed meanwhile on release', async () => {
    const controller = await live();
    controller.hold(B1);
    expect(
      controller.apply(11, [shown(booking({ version: 4 })), shown(booking({ id: B2, version: 1 }))]).put,
    ).toHaveLength(1);
    expect(controller.apply(12, [shown(booking({ version: 5, description: 'Moved' }))])).toEqual(NOTHING);
    expect(controller.known(B1)?.version).toBe(3);
    const released = controller.release(B1);
    expect(released.put.map(({ event }) => [event.id, event.version, event.description])).toEqual([[B1, 5, 'Moved']]);
    expect(controller.release(B1)).toEqual(NOTHING);
    controller.hold(B1);
    controller.apply(13, [{ op: 'booking_removed', id: B1 }]);
    expect(controller.release(B1)).toEqual({ ...NOTHING, remove: [B1] });
  });

  it('keeps a booking held until each hold is released', async () => {
    const controller = await live();
    controller.hold(B1); // the user drags it
    controller.hold(B1); // and the drop is being saved
    controller.apply(11, [shown(booking({ version: 4 }))]);
    expect(controller.release(B1)).toEqual(NOTHING);
    expect(controller.known(B1)?.version).toBe(3);
    expect(controller.release(B1).put.map(({ event }) => event.version)).toEqual([4]);
    expect(controller.release(B1)).toEqual(NOTHING); // one release too many changes nothing
    expect(controller.apply(12, [shown(booking({ version: 5 }))]).put).toHaveLength(1);
  });

  it('keeps the changes that came while a load ran on top of what it loaded', async () => {
    let answer: (response: Response) => void = () => undefined;
    const controller = await live(() => new Promise((resolve) => (answer = resolve)));
    const loading = controller.load(FROM, TO);
    const early = controller.apply(11, [shown(booking({ version: 4, description: 'During the load' }))]);
    expect(early.put).toHaveLength(1); // the view shows it at once, on what it holds now
    controller.apply(12, [shown(booking({ id: B2, version: 1 }))]);
    answer(jsonResponse({ ...timeline(), last_seq: 11, bookings: [booking({ version: 4, description: 'Loaded' })] }));
    const data = await loading;
    const bookings = data.events.filter((event) => !event.busy);
    expect(bookings.map((event) => [event.id, event.version, event.description])).toEqual([
      [B1, 4, 'Loaded'], // seq 11 came with the timeline
      [B2, 1, 'Calibration'], // seq 12 came after it
    ]);
    expect(controller.lastSeq).toBe(12);
  });
});

describe('TimelineController: names and a list without a window (M5 spec §12)', () => {
  const B2 = '0193a0a0-0000-7000-8000-0000000000d2';
  const B3 = '0193a0a0-0000-7000-8000-0000000000d3';
  const FAR = { start: '2027-11-30T09:00:00Z', end: '2027-11-30T10:00:00Z' };

  async function named() {
    const server = fakeFetch(() =>
      jsonResponse({ ...timeline(), last_seq: 10, users: [{ id: 'alice', display_name: 'Alice' }] }),
    );
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(FROM, TO);
    return controller;
  }

  it("names the read's people, and else shows the id", async () => {
    const controller = await named();
    expect(controller.users).toEqual([{ id: 'alice', display_name: 'Alice' }]);
    expect([controller.nameOf('alice'), controller.nameOf('bob'), controller.nameOf(null)]).toEqual([
      'Alice',
      'bob',
      '',
    ]);
    expect(controller.nameOf('open-scheduler')).toBe('open-scheduler');
  });

  it('takes the names that come with a live change, also of a booking the user holds; a name the read gave stays', async () => {
    const controller = await named();
    const users = [
      { id: 'alice', display_name: 'Alice before' },
      { id: 'bob', display_name: 'Bob' },
    ];
    controller.apply(11, [{ op: 'booking', booking: booking({ id: B2, booked_for: 'bob' }), allowed: [], users }]);
    expect([controller.nameOf('bob'), controller.nameOf('alice')]).toEqual(['Bob', 'Alice']);
    expect(controller.timeline?.users.map((user) => user.id)).toEqual(['alice', 'bob']);
    controller.hold(B2);
    const eve = [{ id: 'eve', display_name: 'Eve' }];
    controller.apply(12, [
      { op: 'booking', booking: booking({ id: B2, booked_for: 'eve', version: 9 }), allowed: [], users: eve },
    ]);
    expect(controller.nameOf('eve')).toBe('Eve');
    // An older server names nobody.
    controller.apply(13, [{ op: 'booking', booking: booking({ id: B3, booked_for: 'zed' }), allowed: [] }]);
    expect(controller.nameOf('zed')).toBe('zed');
  });

  it('takes a list of bookings as its own: they replace the read’s, with their actions and names', async () => {
    const controller = await named();
    const requested = booking({ id: B2, ...FAR, status: 'requested', booked_for: 'bob', version: 2 });
    controller.takeList({
      bookings: [requested],
      allowed: { [B2]: ['approve', 'cancel'] },
      users: [
        { id: 'bob', display_name: 'Bob' },
        { id: 'eve', display_name: '' },
      ],
    });
    expect([controller.known(B1), controller.known(B2)?.version]).toEqual([undefined, 2]);
    expect(controller.timeline?.bookings.map((b) => b.id)).toEqual([B2]);
    expect(controller.timeline?.allowed).toEqual({ [B2]: ['approve', 'cancel'] });
    expect([controller.nameOf('bob'), controller.nameOf('alice'), controller.nameOf('eve')]).toEqual([
      'Bob',
      'Alice',
      'eve',
    ]);
    expect(controller.timeline?.users.map((user) => user.id).sort()).toEqual(['alice', 'bob', 'eve']);
  });

  it('after a list, applies live changes at any date', async () => {
    const controller = await named();
    controller.takeList({ bookings: [], allowed: {}, users: [] });
    const change = controller.apply(11, [
      {
        op: 'booking',
        booking: booking({ id: B3, start: '2028-06-01T09:00:00Z', end: '2028-06-01T10:00:00Z' }),
        allowed: [],
      },
    ]);
    expect(change.put.map(({ event }) => event.id)).toEqual([B3]);
    expect(controller.known(B3)).toBeDefined();
  });

  it('keeps a later version it saw while the list was read, and leaves out what went meanwhile', async () => {
    const controller = await named();
    // While the list's pages were read, B1 changed and B2 was declined (the window is the read's still).
    controller.apply(11, [
      { op: 'booking', booking: booking({ version: 5, description: 'Newer' }), allowed: ['update'] },
    ]);
    controller.apply(12, [
      { op: 'booking', booking: booking({ id: B2, ...FAR, status: 'declined', version: 3 }), allowed: [] },
    ]);
    controller.takeList({
      bookings: [booking({ version: 4 }), booking({ id: B2, ...FAR, status: 'requested', version: 2 })],
      allowed: {},
      users: [],
    });
    expect(controller.known(B1)?.description).toBe('Newer');
    expect(controller.known(B2)).toBeUndefined();
  });

  it('takes a request that came live while the list was read, outside the window the read had', async () => {
    const controller = await named();
    // While the list's pages were read, B2 was edited far from the read's one-day window, still requested.
    controller.apply(11, [
      { op: 'booking', booking: booking({ id: B2, ...FAR, status: 'requested', version: 3 }), allowed: ['approve'] },
    ]);
    controller.takeList({
      bookings: [booking({ id: B2, ...FAR, status: 'requested', version: 3 })],
      allowed: { [B2]: ['approve'] },
      users: [],
    });
    expect(controller.known(B2)?.version).toBe(3);
    // An older version that comes late still doesn't bring back what a window left out at a newer one.
    const later = await named();
    later.apply(11, [
      { op: 'booking', booking: booking({ id: B2, ...FAR, status: 'requested', version: 3 }), allowed: [] },
    ]);
    later.takeList({
      bookings: [booking({ id: B2, ...FAR, status: 'requested', version: 2 })],
      allowed: {},
      users: [],
    });
    expect(later.known(B2)).toBeUndefined();
  });
});
