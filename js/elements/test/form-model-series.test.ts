/**
 * Repeating in the form's model (M5 spec §7): a new booking that repeats checks and saves as a series; a series opens,
 * changes and acts as one; an occurrence points to its series.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormModel } from '../src/form/model';
import {
  fakeController,
  formRead,
  json,
  LEAVE,
  S1,
  SCOPE,
  seriesWrite,
  storedBooking,
  storedSeries,
} from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');
// Monday 2027-01-25, 09:00–11:00 in Berlin.
const START = new Date('2027-01-25T08:00:00Z');
const END = new Date('2027-01-25T10:00:00Z');
const WEEKLY = { kind: 'weekly', interval: 1, days: ['MO'], end: { count: 4 } } as const;
const MONDAYS = ['2027-01-25T08:00:00Z', '2027-02-01T08:00:00Z', '2027-02-08T08:00:00Z', '2027-02-15T08:00:00Z'];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const path = (request: Request) => {
  const url = new URL(request.url);
  return `${request.method} ${url.pathname.replace(/^\/api/, '')}${url.search}`;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function serving(answer: (request: Request) => Response | Promise<Response> | undefined) {
  return fakeController(async (request) => {
    const given = await answer(request);
    if (given) return given;
    if (request.url.includes('/timeline')) return json(formRead());
    return json({ status: 404, title: 'Not found', code: 'not_found', detail: 'x', params: {} }, 404);
  });
}

function newForm(controller: ConstructorParameters<typeof FormModel>[0]['controller']) {
  return new FormModel({
    controller,
    timeline: formRead(),
    init: { resources: [{ resourceId: SCOPE }], start: START, end: END },
    now: NOW,
  });
}

describe('a new booking that repeats (spec §7.2)', () => {
  it('starts without a repeat, offers one, and checks the series instead of the booking', async () => {
    const { controller, requests } = serving((request) =>
      request.url.includes('/v1/series') ? json(seriesWrite(MONDAYS)) : undefined,
    );
    const model = newForm(controller);
    await model.load();
    expect([model.repeat, model.showRepeat, model.onConflict]).toEqual([{ kind: 'none' }, true, 'fail']);
    model.setRepeat(WEEKLY);
    await vi.advanceTimersByTimeAsync(400);
    const sent = requests.filter((request) => !request.url.includes('/timeline'));
    expect(sent.map(path)).toEqual(['POST /v1/series?dry_run=true']);
    expect(await sent[0]?.json()).toMatchObject({ rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=MO', on_conflict: 'fail' });
    expect(model.seriesCheck?.ok && model.seriesCheck.series.bookings).toHaveLength(4);
    expect(model.check).toBeUndefined();
  });

  it('moves the weekday the start gave when the start moves, and keeps one the user picked', async () => {
    const model = newForm(serving(() => undefined).controller);
    await model.load();
    model.setRepeat(WEEKLY); // on Mondays, the start's weekday
    model.setPicker('start', { date: '2027-01-27', time: '09:00' }); // a Wednesday
    expect(model.repeat).toEqual({ ...WEEKLY, days: ['WE'] });
    model.setRepeat({ ...WEEKLY, days: ['FR'] });
    model.setPicker('start', { date: '2027-01-26', time: '09:00' });
    expect(model.repeat).toEqual({ ...WEEKLY, days: ['FR'] });
  });

  it('checks the booking again once the user picks "Doesn’t repeat", and drops the series check on its way', async () => {
    const late = deferred<Response>();
    const { controller, requests } = serving((request) => {
      if (request.url.includes('/v1/series')) return late.promise;
      if (request.url.includes('/v1/bookings')) return json({ ...seriesWrite(MONDAYS).bookings[0], usage: [] });
      return undefined;
    });
    const model = newForm(controller);
    await model.load();
    model.setRepeat(WEEKLY);
    await vi.advanceTimersByTimeAsync(400); // the series check runs
    model.setRepeat({ kind: 'none' });
    late.resolve(json(seriesWrite(MONDAYS)));
    await vi.advanceTimersByTimeAsync(400);
    expect(model.seriesCheck).toBeUndefined();
    expect(model.check?.ok).toBe(true);
    expect(requests.filter((r) => !r.url.includes('/timeline')).map(path)).toEqual([
      'POST /v1/series?dry_run=true',
      'POST /v1/bookings?dry_run=true',
    ]);
  });

  it('asks nothing while the choice is incomplete, and can’t save it', async () => {
    const { controller, requests } = serving(() => undefined);
    const model = newForm(controller);
    await model.load();
    await vi.advanceTimersByTimeAsync(400);
    const before = requests.length;
    model.setRepeat({ ...WEEKLY, days: [] });
    await vi.advanceTimersByTimeAsync(400);
    expect(requests.length).toBe(before);
    expect([model.complete, model.repeatProblem]).toEqual([false, 'ui.form.repeat_days']);
  });

  it('saves the series once, with "Skip those dates", and then holds it', async () => {
    const { controller, requests } = serving((request) =>
      request.url.includes('/v1/series') ? json(seriesWrite(MONDAYS.slice(1)), 201) : undefined,
    );
    const model = newForm(controller);
    await model.load();
    model.setRepeat(WEEKLY);
    model.setOnConflict('skip');
    const result = await model.save();
    const writes = requests.filter((r) => !r.url.includes('/timeline') && !r.url.includes('dry_run'));
    expect(writes.map(path)).toEqual(['POST /v1/series']);
    expect(await writes[0]?.json()).toMatchObject({ on_conflict: 'skip' });
    expect(result.ok && 'series' in result && [result.series.id, result.created]).toEqual(['s-1', true]);
    expect(model.storedSeries?.id).toBe('s-1');
    expect(model.isSeries).toBe(true);
    expect(model.changed).toBe(false);
  });

  it('keeps the input when the series is refused', async () => {
    const refused = {
      status: 409,
      title: 'Conflict',
      code: 'series.rejected',
      detail: 'x',
      params: { count: 1 },
      occurrences: [],
    };
    const { controller } = serving((request) => (request.url.includes('/v1/series') ? json(refused, 409) : undefined));
    const model = newForm(controller);
    await model.load();
    model.setRepeat(WEEKLY);
    model.setDescription('Weekly check');
    const result = await model.save();
    expect(result.ok).toBe(false);
    expect([model.saveProblem?.code, model.draft.description, model.repeat]).toEqual([
      'series.rejected',
      'Weekly check',
      WEEKLY,
    ]);
    expect(model.isSeries).toBe(false);
  });
});

const EVERYTHING = { [S1]: ['update', 'delete', 'cancel', 'approve'] } as const;
const S2 = 's-2';

function seriesForm(
  answer: (request: Request) => Response | Promise<Response> | undefined,
  allowed: Record<string, readonly string[]> = EVERYTHING,
) {
  const read = formRead({ series_allowed: allowed as never });
  const served = fakeController(async (request) => {
    const given = await answer(request);
    if (given) return given;
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith(`/v1/series/${S1}`)) return json(storedSeries());
    if (request.url.includes('/timeline')) return json(read);
    return json({ status: 404, title: 'Not found', code: 'not_found', detail: 'x', params: {} }, 404);
  });
  const model = new FormModel({ controller: served.controller, timeline: read, init: { seriesId: S1 }, now: NOW });
  const writes = () => served.requests.filter((r) => r.method !== 'GET' && !r.url.includes('dry_run'));
  return { model, requests: served.requests, writes };
}

describe('a series (spec §7.3)', () => {
  it('keeps a stored series’ weekday when its start moves: the rule is the series’, not the form’s pick', async () => {
    const { model } = seriesForm(() => undefined);
    await model.load();
    const before = model.repeat;
    model.setPicker('start', { date: '2027-01-29', time: '09:00' }); // a Friday
    expect(model.repeat).toEqual(before);
  });

  it('opens from its template with its rule as a choice, a locked type and no "Confirm now"', async () => {
    const { model, requests } = seriesForm(() => undefined);
    await model.load();
    expect(requests.map(path)).toEqual([`GET /v1/series/${S1}?include=allowed`]);
    expect([model.state, model.isSeries, model.showRepeat, model.showConfirm, model.readOnly]).toEqual([
      'ready',
      true,
      true,
      false,
      false,
    ]);
    expect(model.repeat).toEqual({ kind: 'weekly', interval: 1, days: ['MO'], end: { count: 4 } });
    expect(model.draft.start).toEqual(new Date('2027-01-25T08:00:00Z'));
    model.setType('type-leave');
    expect(model.draft.bookingTypeId).toBe('type-lab');
    model.setRepeat({ kind: 'none' });
    expect(model.repeat.kind).toBe('weekly');
    expect(model.changed).toBe(false);
  });

  it('sends only a template change, against the version it shows', async () => {
    const { model, writes } = seriesForm((request) =>
      request.method === 'PATCH' ? json(seriesWrite(MONDAYS, { version: 4, description: 'Weekly' })) : undefined,
    );
    await model.load();
    model.setDescription('Weekly');
    expect(model.scheduleNote).toBe(false);
    const result = await model.save();
    expect(result.ok && 'series' in result && result.created).toBe(false);
    const [patch] = writes();
    expect([path(patch as Request), patch?.headers.get('if-match')]).toEqual([`PATCH /v1/series/${S1}`, '"3"']);
    expect(await patch?.json()).toEqual({ description: 'Weekly', on_conflict: 'fail' });
    expect(model.storedSeries?.version).toBe(4);
  });

  it('says a schedule change starts a new series, and then holds the new one', async () => {
    const { model, writes } = seriesForm((request) => {
      if (request.method !== 'PATCH') return undefined;
      const id = new URL(request.url).pathname.split('/').at(-1);
      return json(seriesWrite(MONDAYS.slice(1), { id: id === S1 ? S2 : 's-3', version: 1 }));
    });
    await model.load();
    model.setRepeat({ kind: 'weekly', interval: 1, days: ['MO', 'TH'], end: { count: 4 } });
    expect(model.scheduleNote).toBe(true);
    await model.save();
    expect(model.storedSeries?.id).toBe(S2);
    model.setDescription('Again');
    await model.save();
    expect(writes().map(path)).toEqual([`PATCH /v1/series/${S1}`, `PATCH /v1/series/${S2}`]);
  });

  it('keeps a rule the choices can’t show, and doesn’t send it back', async () => {
    const yearly = storedSeries({ rule: 'FREQ=YEARLY;COUNT=3' });
    const { model, writes } = seriesForm((request) => {
      if (request.method === 'GET' && request.url.includes('/v1/series/')) return json(yearly);
      return request.method === 'PATCH' ? json(seriesWrite(MONDAYS)) : undefined;
    });
    await model.load();
    expect(model.repeat).toEqual({ kind: 'rule', text: 'FREQ=YEARLY;COUNT=3' });
    model.setDescription('Yearly');
    await model.save();
    expect(await writes()[0]?.json()).toEqual({ description: 'Yearly', on_conflict: 'fail' });
  });

  it('after a 412 on Save, a status button or Delete, loads their version with the input on top', async () => {
    const theirs = storedSeries({ version: 5, description: 'Their text' });
    let reads = 0;
    const sent: string[] = [];
    const { model } = seriesForm((request) => {
      if (request.method === 'GET' && request.url.includes('/v1/series/')) {
        reads += 1;
        return json(reads === 1 ? storedSeries() : theirs);
      }
      if (request.method === 'GET' || request.url.includes('dry_run')) return undefined;
      sent.push(`${request.method} ${request.headers.get('if-match')}`);
      const stale = { status: 412, title: 'x', code: 'series.stale', detail: 'x', params: {} };
      return request.headers.get('if-match') === '"5"'
        ? request.method === 'DELETE'
          ? new Response(null, { status: 204 })
          : json(seriesWrite(MONDAYS, { version: 6 }))
        : json(stale, 412);
    });
    await model.load();
    model.setDescription('Mine');
    expect((await model.save()).ok).toBe(false);
    expect([model.saveProblem?.code, model.storedSeries?.version, model.draft.description]).toEqual([
      'ui.form.changed_elsewhere',
      5,
      'Mine',
    ]);
    expect((await model.save()).ok).toBe(true);
    expect(sent).toEqual(['PATCH "3"', 'PATCH "5"']);
  });

  it('acts and deletes against the version it shows, and loads theirs after a 412', async () => {
    const theirs = storedSeries({ version: 5 });
    let reads = 0;
    const sent: string[] = [];
    const { model } = seriesForm((request) => {
      if (request.method === 'GET' && request.url.includes('/v1/series/')) {
        reads += 1;
        return json(reads === 1 ? storedSeries() : theirs);
      }
      if (request.method === 'GET') return undefined;
      sent.push(
        `${request.method} ${new URL(request.url).pathname.split('/').at(-1)} ${request.headers.get('if-match')}`,
      );
      if (request.headers.get('if-match') !== '"5"') {
        return json({ status: 412, title: 'x', code: 'series.stale', detail: 'x', params: {} }, 412);
      }
      return request.method === 'DELETE' ? new Response(null, { status: 204 }) : json(seriesWrite([], { version: 6 }));
    });
    await model.load();
    expect((await model.actSeries('cancel')).ok).toBe(false);
    expect([model.saveProblem?.code, model.storedSeries?.version]).toEqual(['ui.form.changed_elsewhere', 5]);
    expect((await model.actSeries('cancel')).ok).toBe(true);
    expect((await model.removeSeries()).ok).toBe(false); // the cancel made it version 6; the form holds 6 now
    expect(sent).toEqual([`POST cancel "3"`, `POST cancel "5"`, `DELETE ${S1} "6"`]);
  });

  it('offers the buttons series_allowed allows, and is read-only without update', async () => {
    const all = seriesForm(() => undefined);
    await all.model.load();
    expect(all.model.seriesActions).toEqual(['approve', 'decline', 'cancel', 'delete']);
    const dana = seriesForm(() => undefined, { [S1]: [] });
    await dana.model.load();
    expect([dana.model.readOnly, dana.model.seriesActions]).toEqual([true, []]);
    expect(dana.model.readOnlyNote).toBe('ui.form.series_read_only');
    const canceller = seriesForm(() => undefined, { [S1]: ['cancel'] });
    await canceller.model.load();
    expect([canceller.model.readOnly, canceller.model.seriesActions]).toEqual([true, ['cancel']]);
  });
});

describe('a series of a type that needs approval', () => {
  function leaveSeries(stage: string | null, checked: 'confirmed' | 'requested' = 'confirmed') {
    const series = { booking_type_id: LEAVE, fields: { reason: 'Course' }, approval_stage: stage };
    return seriesForm((request) => {
      if (request.method === 'GET' && request.url.includes('/v1/series/')) return json(storedSeries(series));
      if (request.method === 'PATCH') {
        const write = seriesWrite(MONDAYS, series);
        return json({ ...write, bookings: write.bookings.map((booking) => ({ ...booking, status: checked })) });
      }
      return undefined;
    });
  }

  it('saves its changes under "Save", unless the check says they make its dates requests again', async () => {
    const { model } = leaveSeries(null);
    await model.load();
    model.setDescription('Weekly course, room 2');
    expect(model.saveLabel).toBe('ui.form.save');
    await vi.advanceTimersByTimeAsync(400); // the series check: its dates stay confirmed
    expect([model.seriesCheck?.ok, model.saveLabel]).toEqual([true, 'ui.form.save']);
    const moved = leaveSeries(null, 'requested').model;
    await moved.load();
    moved.setDescription('Weekly course, room 2');
    await vi.advanceTimersByTimeAsync(400);
    expect([moved.seriesCheck?.ok, moved.saveLabel]).toEqual([true, 'ui.form.request']);
  });

  it('offers Approve and Decline only while something in it waits for approval', async () => {
    const confirmed = leaveSeries(null);
    await confirmed.model.load();
    expect(confirmed.model.seriesActions).toEqual(['cancel', 'delete']);
    const waiting = leaveSeries('lead');
    await waiting.model.load();
    expect(waiting.model.seriesActions).toEqual(['approve', 'decline', 'cancel', 'delete']);
  });
});

describe('an occurrence (spec §7.3)', () => {
  const occurrence = storedBooking({ id: 'b-occ', series_id: S1, recurrence_id: '2027-01-25T08:00:00Z' });

  it('is a booking of its own that knows its series, and "Edit the series" opens the series', async () => {
    const read = formRead({
      bookings: [occurrence],
      allowed: { 'b-occ': ['update', 'view_private'] },
      series_allowed: EVERYTHING as never,
    });
    const { controller, requests } = fakeController((request) => {
      if (request.method === 'GET' && request.url.includes('/v1/series/')) return json(storedSeries());
      if (request.method === 'PATCH') return json({ ...occurrence, version: 4, description: 'Only this one' });
      return json(read);
    });
    const model = new FormModel({ controller, timeline: read, init: { bookingId: 'b-occ' }, now: NOW });
    await model.load();
    expect([model.occurrenceOf, model.showRepeat, model.isSeries]).toEqual([S1, false, false]);
    model.setDescription('Only this one');
    await model.save();
    expect(requests.filter((r) => r.method === 'PATCH').map(path)).toEqual(['PATCH /v1/bookings/b-occ']);
    await model.editSeries();
    expect([model.state, model.isSeries, model.occurrenceOf, model.showRepeat]).toEqual([
      'ready',
      true,
      undefined,
      true,
    ]);
    expect(model.hidden.size).toBe(0); // the occurrence's view_private
  });
});

describe('the rights the series read answers (review I1, I2)', () => {
  const EVERY = ['update', 'delete', 'cancel', 'approve'] as const;

  it('asks the series read for them, and uses them when the view’s read doesn’t list the series', async () => {
    const { model, requests } = seriesForm(
      (request) =>
        request.method === 'GET' && request.url.includes('/v1/series/')
          ? json(storedSeries({ allowed: [...EVERY] }))
          : undefined,
      {},
    );
    await model.load();
    expect(new URL(requests[0]?.url ?? '').searchParams.get('include')).toBe('allowed');
    expect([model.readOnly, model.seriesActions]).toEqual([false, ['approve', 'decline', 'cancel', 'delete']]);
  });

  it('opens from an occurrence whose series came in live, with the series’ own rights', async () => {
    const occurrence = storedBooking({ id: 'b-live', series_id: S1, recurrence_id: '2027-01-25T08:00:00Z' });
    const read = formRead({ bookings: [occurrence], allowed: { 'b-live': ['approve'] }, series_allowed: {} });
    const { controller } = fakeController((request) =>
      request.url.includes('/v1/series/') ? json(storedSeries({ allowed: ['approve'] })) : json(read),
    );
    const model = new FormModel({ controller, timeline: read, init: { bookingId: 'b-live' }, now: NOW });
    await model.load();
    await model.editSeries();
    expect([model.isSeries, model.readOnly, model.seriesActions]).toEqual([true, true, ['approve', 'decline']]);
  });

  it('shows the private fields as the series read says, whatever an occurrence in the view says', async () => {
    const leave = { booking_type_id: LEAVE, fields: { reason: 'Surgery', note: 'x' } };
    type Right = 'update' | 'view_private';
    const hidden = async (allowed: Right[], occurrenceAllowed: Right[]) => {
      const occurrence = storedBooking({ id: 'b-o', series_id: S1, recurrence_id: '2027-01-25T08:00:00Z', ...leave });
      const read = formRead({ bookings: [occurrence], allowed: { 'b-o': occurrenceAllowed } });
      const { controller } = fakeController((request) =>
        request.url.includes('/v1/series/') ? json(storedSeries({ ...leave, allowed })) : json(read),
      );
      const model = new FormModel({ controller, timeline: read, init: { seriesId: S1 }, now: NOW });
      await model.load();
      return [...model.hidden];
    };
    expect(await hidden(['update', 'view_private'], [])).toEqual([]);
    expect(await hidden(['update'], ['update', 'view_private'])).toEqual(['reason']);
  });

  it('keeps them for the new series a change of schedule starts', async () => {
    const { model } = seriesForm((request) => {
      if (request.method === 'GET' && request.url.includes('/v1/series/')) {
        return json(storedSeries({ allowed: [...EVERY] }));
      }
      return request.method === 'PATCH' ? json(seriesWrite(MONDAYS.slice(1), { id: 's-new', version: 1 })) : undefined;
    }, {});
    await model.load();
    model.setRepeat({ kind: 'weekly', interval: 1, days: ['MO', 'TH'], end: { count: 4 } });
    await model.save();
    expect([model.storedSeries?.id, model.readOnly, model.seriesActions.length]).toEqual(['s-new', false, 4]);
  });
});

describe('"Edit the series" that fails (review I3)', () => {
  it('keeps the occurrence, editable, and says why', async () => {
    const occurrence = storedBooking({ id: 'b-occ', series_id: S1, recurrence_id: '2027-01-25T08:00:00Z' });
    const read = formRead({ bookings: [occurrence], allowed: { 'b-occ': ['update'] } });
    const forbidden = { status: 403, title: 'Forbidden', code: 'forbidden', detail: 'x', params: {} };
    const { controller, requests } = fakeController((request) => {
      if (request.url.includes('/v1/series/')) return json(forbidden, 403);
      if (request.method === 'PATCH') return json({ ...occurrence, version: 4, description: 'Mine' });
      return json(read);
    });
    const model = new FormModel({ controller, timeline: read, init: { bookingId: 'b-occ' }, now: NOW });
    await model.load();
    await model.editSeries();
    expect([model.state, model.isSeries, model.occurrenceOf, model.saveProblem?.code]).toEqual([
      'ready',
      false,
      S1,
      'forbidden',
    ]);
    model.setDescription('Mine');
    expect((await model.save()).ok).toBe(true);
    expect(requests.filter((r) => r.method === 'PATCH').map(path)).toEqual(['PATCH /v1/bookings/b-occ']);
  });
});

describe('whom a stored series is for (review I5)', () => {
  it('shows the series’ own booked_for, not the default for its resources', async () => {
    const { model } = seriesForm((request) =>
      request.method === 'GET' && request.url.includes('/v1/series/')
        ? json(storedSeries({ booked_for: 'bob', allowed: ['update'] }))
        : undefined,
    );
    await model.load();
    expect(model.bookedFor).toBe('bob');
    model.setBookedFor(null);
    expect(model.bookedFor).toBeNull();
  });
});

describe('"Save anyway" for a series (review I6)', () => {
  it('offers it when every refused occurrence can be overridden, and checks again with override_rules', async () => {
    const short = { code: 'booking.too_short', path: ['end'], params: {}, overridable: true };
    const refused = {
      status: 409,
      title: 'Conflict',
      code: 'series.rejected',
      detail: 'x',
      params: { count: 1 },
      occurrences: [
        {
          recurrence_id: MONDAYS[1],
          start: MONDAYS[1],
          end: '2027-02-01T10:00:00Z',
          problem: { status: 422, code: 'validation_failed', detail: 'x', params: {}, errors: [short] },
        },
      ],
    };
    const bodies: Record<string, unknown>[] = [];
    const { controller } = fakeController(async (request) => {
      if (request.url.includes('/timeline')) return json(formRead({ actions: ['book', 'override'] as never }));
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return body.override_rules ? json(seriesWrite(MONDAYS)) : json(refused, 409);
    });
    const model = new FormModel({
      controller,
      timeline: formRead({ actions: ['book', 'override'] as never }),
      init: { resources: [{ resourceId: SCOPE }], start: START, end: END },
      now: NOW,
    });
    await model.load();
    model.setRepeat(WEEKLY);
    await vi.advanceTimersByTimeAsync(400);
    expect([model.seriesCheck?.ok, model.canOverride]).toEqual([false, true]);
    model.setOverride(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(bodies.at(-1)).toMatchObject({ override_rules: true, rule: expect.any(String) });
    expect([model.seriesCheck?.ok, model.canOverride]).toEqual([true, true]);
  });
});

describe('a series that has begun (review I7)', () => {
  const opened = async (start: string, allowed: readonly string[] = ['update']) => {
    const { model } = seriesForm((request) =>
      request.method === 'GET' && request.url.includes('/v1/series/')
        ? json(storedSeries({ start, end: '2027-01-25T10:00:00Z', allowed: allowed as never }))
        : undefined,
    );
    await model.load();
    return model;
  };

  it('says so when its first date is before now, for a user who may change it', async () => {
    expect((await opened('2027-01-11T08:00:00Z')).seriesBegun).toBe(true); // NOW is January 18
    expect((await opened('2027-01-25T08:00:00Z')).seriesBegun).toBe(false);
    expect((await opened('2027-01-11T08:00:00Z', ['delete'])).seriesBegun).toBe(false); // read-only
  });

  it('says nothing for a new booking, even one that starts before now', async () => {
    const model = newForm(serving(() => undefined).controller);
    await model.load();
    model.setRepeat(WEEKLY);
    expect(model.seriesBegun).toBe(false);
  });
});
