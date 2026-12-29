/**
 * The booking form's model (M5 spec §4): what it loads, the draft as the user edits it, and what it saves. Headless:
 * Bryntum's widgets can't be built under happy-dom, so the element's widgets are tested end to end.
 */
import type { Timeline } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { FormModel } from '../src/form/model';
import {
  ANA,
  B1,
  BEN,
  fakeController,
  formRead,
  json,
  LAB,
  LASER,
  LEAVE,
  SCOPE,
  storedBooking,
  WS,
} from './form-fixtures';

const NOW = () => new Date('2027-01-18T07:12:00Z');

function serving(read = formRead(), extra: (request: Request) => Response | undefined = () => undefined) {
  return fakeController((request) => {
    const answer = extra(request);
    if (answer) return answer;
    if (request.url.includes('/timeline')) return json(read);
    return json({ status: 404, title: 'Not found', code: 'not_found', detail: 'x', params: {} }, 404);
  });
}

describe('loading', () => {
  it('reads the timeline once, for the day of the new booking’s start, and starts with the type asked for', async () => {
    const { controller, requests } = serving();
    const model = new FormModel({
      controller,
      init: { bookingTypeId: LEAVE, resources: [{ resourceId: ANA }], start: new Date('2027-01-20T10:00:00Z') },
      now: NOW,
    });
    await model.load();
    expect(model.state).toBe('ready');
    const reads = requests.filter((request) => request.url.includes('/timeline'));
    expect(reads).toHaveLength(1);
    const url = new URL(reads[0]?.url ?? '');
    expect(url.pathname).toBe(`/api/v1/workspaces/${WS}/timeline`);
    const from = Date.parse(url.searchParams.get('from') ?? '');
    const to = Date.parse(url.searchParams.get('to') ?? '');
    expect(from <= Date.parse('2027-01-20T10:00:00Z') && Date.parse('2027-01-20T10:00:00Z') < to).toBe(true);
    expect(model.types.map((type) => type.id)).toEqual([LAB, LEAVE]);
    expect(model.draft).toMatchObject({ bookingTypeId: LEAVE, resources: [{ resourceId: ANA, amount: 100 }] });
    // A day type: whole days in Berlin, from the start's day.
    expect([model.draft.start.toISOString(), model.draft.end.toISOString()]).toEqual([
      '2027-01-19T23:00:00.000Z',
      '2027-01-20T23:00:00.000Z',
    ]);
  });

  it('uses the view’s read instead of reading again', async () => {
    const { controller, requests } = serving();
    const model = new FormModel({ controller, timeline: formRead(), init: {}, now: NOW });
    await model.load();
    expect(requests).toHaveLength(0);
    expect(model.draft.bookingTypeId).toBe(LAB); // the first type
    // Now on the type's 30-minute grid, an hour long.
    expect([model.draft.start.toISOString(), model.draft.end.toISOString()]).toEqual([
      '2027-01-18T07:00:00.000Z',
      '2027-01-18T08:00:00.000Z',
    ]);
  });

  it('starts a new booking of a type with any times at the minute, not at the clock’s second', async () => {
    const read = formRead();
    const any = read.booking_types.map((type) => (type.id === LAB ? { ...type, granularity: 'any' as const } : type));
    const model = new FormModel({
      controller: serving().controller,
      timeline: { ...read, booking_types: any },
      init: {},
      now: () => new Date('2027-01-18T07:12:42.315Z'),
    });
    await model.load();
    expect([model.draft.start.toISOString(), model.draft.end.toISOString()]).toEqual([
      '2027-01-18T07:12:00.000Z',
      '2027-01-18T08:12:00.000Z',
    ]);
  });

  it('reads the booking, then the timeline for its day, and edits it as stored', async () => {
    const { controller, requests } = serving(formRead(), (request) =>
      request.url.endsWith(`/v1/bookings/${B1}`) ? json(storedBooking()) : undefined,
    );
    const model = new FormModel({ controller, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      `/api/v1/bookings/${B1}`,
      `/api/v1/workspaces/${WS}/timeline`,
    ]);
    expect(model.stored?.id).toBe(B1);
    expect(model.allowed).toEqual(['update', 'delete', 'cancel']);
    expect(model.readOnly).toBe(false);
    expect(model.draft.end.toISOString()).toBe('2027-01-18T09:47:00.000Z');
  });

  it('shows a booking the read leaves out (declined, cancelled) read-only, from the booking itself', async () => {
    const declined = storedBooking({ status: 'declined' });
    const { controller } = serving(formRead({ bookings: [], allowed: {} }), (request) =>
      request.url.endsWith(`/v1/bookings/${B1}`) ? json(declined) : undefined,
    );
    const model = new FormModel({ controller, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect(model.stored?.status).toBe('declined');
    expect(model.readOnly).toBe(true);
    expect(model.readOnlyNote).toBe('ui.form.read_only');
  });

  it('says why a stored booking is read-only, and says nothing for one the user may change or a new one', async () => {
    const edit = new FormModel({ controller: serving().controller, timeline: formRead(), init: { bookingId: B1 } });
    await edit.load();
    expect([edit.readOnly, edit.readOnlyNote]).toEqual([false, undefined]);
    const view = formRead({ actions: [], allowed: { [B1]: ['cancel'] } });
    const fresh = new FormModel({ controller: serving().controller, timeline: view, init: {}, now: NOW });
    await fresh.load();
    expect([fresh.readOnly, fresh.readOnlyNote]).toEqual([true, undefined]);
    const shown = new FormModel({ controller: serving().controller, timeline: view, init: { bookingId: B1 } });
    await shown.load();
    expect([shown.readOnly, shown.readOnlyNote]).toEqual([true, 'ui.form.read_only']);
  });

  it('shows the private fields the server sent with a booking the read leaves out, and hides those it left out', async () => {
    // Bob's own declined leave: the server sends him its reason, as he may see it; the read leaves the booking out.
    const declined = storedBooking({
      booking_type_id: LEAVE,
      status: 'declined',
      created_by: 'bob',
      booked_for: 'bob',
      fields: { reason: 'Flu' },
    });
    const { controller } = serving(formRead({ bookings: [], allowed: {} }), (request) =>
      request.url.endsWith(`/v1/bookings/${B1}`) ? json(declined) : undefined,
    );
    const model = new FormModel({ controller, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect(model.fieldDefs.map((def) => def.key)).toEqual(['reason', 'note']);
    expect(model.draft.fields).toEqual({ reason: 'Flu' });
    // Without it (redacted, or never set), the field stays hidden rather than showing empty.
    const redacted = new FormModel({
      controller: serving(formRead({ bookings: [], allowed: {} }), (request) =>
        request.url.endsWith(`/v1/bookings/${B1}`) ? json({ ...declined, fields: {} }) : undefined,
      ).controller,
      init: { bookingId: B1 },
      now: NOW,
    });
    await redacted.load();
    expect(redacted.fieldDefs.map((def) => def.key)).toEqual(['note']);
  });

  it('is read-only without `book` for a new booking, or without `update` for an edit', async () => {
    const view = formRead({ actions: [], allowed: { [B1]: ['cancel'] } });
    const fresh = new FormModel({ controller: serving().controller, timeline: view, init: {}, now: NOW });
    await fresh.load();
    expect(fresh.readOnly).toBe(true);
    const edit = new FormModel({ controller: serving().controller, timeline: view, init: { bookingId: B1 }, now: NOW });
    await edit.load();
    expect(edit.readOnly).toBe(true);
  });

  it('tells a failed read', async () => {
    const { controller } = fakeController(() =>
      json({ status: 403, title: 'Forbidden', code: 'forbidden', detail: 'x', params: {} }, 403),
    );
    const model = new FormModel({ controller, init: {}, now: NOW });
    await model.load();
    expect(model.state).toBe('failed');
    expect(model.problem?.code).toBe('forbidden');
  });
});

describe('a request waiting at a stage (M8 spec §3.5)', () => {
  const STAGES = [
    { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
    { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
  ] as const;

  it('names the stage the stored request waits at; its approve button stays Approve', async () => {
    const base = formRead();
    const types = base.booking_types.map((type) =>
      type.id === LEAVE ? { ...type, approval_stages: [...STAGES] } : type,
    );
    const request = storedBooking({ booking_type_id: LEAVE, status: 'requested', approval_stage: 'hr' });
    const read = { ...base, booking_types: types, bookings: [request], allowed: { [B1]: ['approve' as const] } };
    const { controller } = serving(read, (r) => (r.url.endsWith(`/v1/bookings/${B1}`) ? json(request) : undefined));
    const model = new FormModel({ controller, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect(model.waiting).toEqual({ label: 'HR', index: 2, count: 2 });
    expect(model.statusActions).toEqual(['approve', 'decline']);
  });

  it('names nothing for a confirmed booking or a new one', async () => {
    const { controller } = serving();
    const model = new FormModel({ controller, init: { bookingId: B1 }, now: NOW });
    expect(model.waiting).toBeNull();
    const confirmed = serving(formRead(), (r) =>
      r.url.endsWith(`/v1/bookings/${B1}`) ? json(storedBooking()) : undefined,
    );
    const edit = new FormModel({ controller: confirmed.controller, init: { bookingId: B1 }, now: NOW });
    await edit.load();
    expect(edit.waiting).toBeNull();
  });
});

describe('editing the draft', () => {
  async function ready(init = {}) {
    const server = serving();
    const model = new FormModel({ controller: server.controller, timeline: formRead(), init, now: NOW });
    await model.load();
    return { model, ...server };
  }

  it('tells its listeners about every change until they stop listening', async () => {
    const { model } = await ready();
    let calls = 0;
    const stop = model.subscribe(() => calls++);
    model.setDescription('Plans');
    stop();
    model.setDescription('More plans');
    expect(calls).toBe(1);
    expect(model.draft.description).toBe('More plans');
  });

  it('switches the type: whole days, the new default amounts, the shared fields', async () => {
    const { model } = await ready({ resources: [{ resourceId: LASER }] });
    model.setType(LEAVE);
    expect(model.type?.id).toBe(LEAVE);
    expect(model.draft.resources).toEqual([{ resourceId: LASER, amount: 100 }]);
    expect([model.draft.start.toISOString(), model.draft.end.toISOString()]).toEqual([
      '2027-01-17T23:00:00.000Z',
      '2027-01-18T23:00:00.000Z',
    ]);
  });

  it('keeps the amounts of resources it keeps and gives new ones the type’s default', async () => {
    const { model } = await ready({ bookingTypeId: LEAVE, resources: [{ resourceId: ANA }] });
    model.setAmount(ANA, 50);
    model.setResources([ANA, BEN]);
    expect(model.draft.resources).toEqual([
      { resourceId: ANA, amount: 50 },
      { resourceId: BEN, amount: 100 },
    ]);
  });

  it('shows and takes the times in the zone of the type’s pickers, snapping what changed', async () => {
    const { model } = await ready({ resources: [{ resourceId: SCOPE }] });
    expect(model.pickerZone).toBe('Europe/Berlin'); // no display zone given: the workspace's
    expect(model.picker('start')).toEqual({ date: '2027-01-18', time: '08:00' });
    model.setPicker('start', { date: '2027-01-18', time: '08:10' });
    expect(model.draft.start.toISOString()).toBe('2027-01-18T07:00:00.000Z');
    model.setPicker('start', { date: '2027-01-18', time: '10:00' }); // past the end: the end moves one step after it
    expect([model.draft.start.toISOString(), model.draft.end.toISOString()]).toEqual([
      '2027-01-18T09:00:00.000Z',
      '2027-01-18T09:30:00.000Z',
    ]);
  });

  it('names the zone the pickers are in when it isn’t the browser’s', async () => {
    const { model } = await ready();
    expect(model.zoneNote).toBe('Europe/Berlin'); // the tests run in UTC
  });

  it('is complete with a type, a resource and times in order', async () => {
    const { model } = await ready();
    expect(model.complete).toBe(false);
    model.setResources([SCOPE]);
    expect(model.complete).toBe(true);
  });
});

describe('saving', () => {
  it('posts a new booking and answers it as created', async () => {
    const { controller, requests } = serving(formRead(), (request) =>
      request.method === 'POST' ? json({ ...storedBooking({ id: 'b-new' }), warnings: [] }, 201) : undefined,
    );
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    model.setDescription('Imaging');
    const result = await model.save();
    expect(result).toMatchObject({ ok: true, created: true, booking: { id: 'b-new' } });
    const post = requests.find((request) => request.method === 'POST');
    expect(new URL(post?.url ?? '').pathname).toBe('/api/v1/bookings');
    expect(await post?.json()).toStrictEqual({
      booking_type_id: LAB,
      start: '2027-01-18T07:00:00.000Z',
      end: '2027-01-18T08:00:00.000Z',
      resources: [{ resource_id: SCOPE, amount: null }],
      description: 'Imaging',
    });
  });

  it('knows whether anything was entered, which closing it would lose', async () => {
    const { controller } = serving();
    await controller.load(new Date('2027-01-18T00:00:00Z'), new Date('2027-01-19T00:00:00Z'));
    const fresh = new FormModel({
      controller,
      timeline: controller.timeline,
      init: { resources: [{ resourceId: SCOPE }] },
    });
    expect(fresh.edited).toBe(false); // nor while it loads
    await fresh.load();
    expect([fresh.changed, fresh.edited]).toEqual([true, false]);
    fresh.setDescription('Imaging');
    expect(fresh.edited).toBe(true);
    fresh.setDescription(''); // emptied again
    expect(fresh.edited).toBe(false);
    fresh.setPicker('start', { date: '2027-01-19', time: '09:30' });
    expect(fresh.edited).toBe(true);

    const repeats = new FormModel({ controller, timeline: controller.timeline, init: {}, now: NOW });
    await repeats.load();
    repeats.setRepeat({ kind: 'daily', interval: 1, end: { count: 3 } });
    expect(repeats.edited).toBe(true);

    // A repeat it opens with isn't entered.
    const init = { resources: [{ resourceId: SCOPE }], rule: 'FREQ=DAILY;COUNT=3' };
    const drafted = new FormModel({ controller, timeline: controller.timeline, init, now: NOW });
    await drafted.load();
    expect([drafted.repeat.kind, drafted.edited]).toEqual(['daily', false]);

    const stored = new FormModel({ controller, timeline: controller.timeline, init: { bookingId: B1 }, now: NOW });
    await stored.load();
    expect(stored.edited).toBe(false);
    stored.setDescription('Imaging twice');
    expect(stored.edited).toBe(true);

    const read = new FormModel({ controller, timeline: controller.timeline, init, readOnly: true, now: NOW });
    await read.load();
    read.setDescription('Imaging');
    expect(read.edited).toBe(false);
  });

  it('patches only what changed, with If-Match', async () => {
    const { controller, requests } = serving(formRead(), (request) =>
      request.method === 'PATCH' ? json({ ...storedBooking({ version: 4 }), warnings: [] }) : undefined,
    );
    await controller.load(new Date('2027-01-18T00:00:00Z'), new Date('2027-01-19T00:00:00Z'));
    const model = new FormModel({ controller, timeline: controller.timeline, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect(model.changed).toBe(false);
    model.setPicker('start', { date: '2027-01-18', time: '09:30' });
    expect(model.changed).toBe(true);
    const result = await model.save();
    expect(result).toMatchObject({ ok: true, created: false });
    const patch = requests.find((request) => request.method === 'PATCH');
    expect(patch?.headers.get('if-match')).toBe('"3"');
    expect(await patch?.json()).toStrictEqual({ start: '2027-01-18T08:30:00.000Z' }); // the off-grid end stays
  });

  it('says what the server refused, and keeps the draft', async () => {
    const refusal = {
      status: 409,
      title: 'Conflict',
      code: 'booking.conflict',
      detail: 'x',
      params: {},
      errors: [],
    };
    const { controller } = serving(formRead(), (request) =>
      request.method === 'POST' ? json(refusal, 409) : undefined,
    );
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    const result = await model.save();
    expect(result).toMatchObject({ ok: false, problem: { code: 'booking.conflict' } });
    expect(model.saveProblem?.code).toBe('booking.conflict');
    expect(model.draft.resources).toEqual([{ resourceId: SCOPE, amount: null }]);
  });
});

describe('custom fields', () => {
  const leave = storedBooking({
    booking_type_id: LEAVE,
    start: '2027-01-17T23:00:00Z',
    end: '2027-01-18T23:00:00Z',
    resources: [{ resource_id: ANA, amount: 100 }],
    fields: { note: 'Trip' },
  });

  async function editing(allowed: string[]) {
    const read = formRead({ bookings: [leave], allowed: { [B1]: allowed as never } });
    const model = new FormModel({
      controller: serving(read).controller,
      timeline: read,
      init: { bookingId: B1 },
      now: NOW,
    });
    await model.load();
    return model;
  }

  it('shows a new booking’s private fields, since its maker may see them', async () => {
    const model = new FormModel({
      controller: serving().controller,
      timeline: formRead(),
      init: { bookingTypeId: LEAVE, resources: [{ resourceId: ANA }] },
      now: NOW,
    });
    await model.load();
    expect(model.fieldDefs.map((field) => field.key)).toEqual(['reason', 'note']);
    expect(model.complete).toBe(false); // the reason is required
    model.setField('reason', 'Doctor');
    expect(model.complete).toBe(true);
  });

  it('hides an edit’s private fields without view_private: not shown, not sent, not required', async () => {
    const model = await editing(['update']);
    expect(model.fieldDefs.map((field) => field.key)).toEqual(['note']);
    expect(model.complete).toBe(true);
    model.setField('note', 'Longer trip');
    model.setField('reason', 'Leaked?');
    expect(model.changed).toBe(true);
    expect(changedFields(model)).toStrictEqual({ note: 'Longer trip' });
  });

  it('shows them with view_private', async () => {
    const model = await editing(['update', 'view_private']);
    expect(model.fieldDefs.map((field) => field.key)).toEqual(['reason', 'note']);
  });

  it('keeps showing and sending a new booking’s private fields once saved: its maker may see them', async () => {
    const { controller } = serving(formRead(), (request) =>
      request.method === 'POST' && !new URL(request.url).searchParams.has('dry_run')
        ? json(
            {
              ...storedBooking({ id: 'b-new', version: 1, booking_type_id: LEAVE, fields: { reason: 'Doctor' } }),
              warnings: [],
              usage: [],
            },
            201,
          )
        : undefined,
    );
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { bookingTypeId: LEAVE, resources: [{ resourceId: ANA }] },
      now: NOW,
    });
    await model.load();
    model.setField('reason', 'Doctor');
    await model.save();
    expect(model.allowed).toContain('view_private');
    expect(model.fieldDefs.map((field) => field.key)).toEqual(['reason', 'note']);
    model.setField('note', 'Back on Monday');
    expect(changedFields(model)).toStrictEqual({ reason: 'Doctor', note: 'Back on Monday' }); // the reason isn't erased
  });
});

describe('a host that hides private fields from their maker', () => {
  it('leaves them alone once saved, when the answer leaves out the value sent', async () => {
    const { controller } = serving(formRead(), (request) =>
      request.method === 'POST' && !new URL(request.url).searchParams.has('dry_run')
        ? json({ ...storedBooking({ id: 'b-new', booking_type_id: LEAVE, fields: {} }), warnings: [], usage: [] }, 201)
        : undefined,
    );
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { bookingTypeId: LEAVE, resources: [{ resourceId: ANA }] },
      now: NOW,
    });
    await model.load();
    model.setField('reason', 'Doctor');
    await model.save();
    expect(model.allowed).not.toContain('view_private');
    expect(model.fieldDefs.map((field) => field.key)).toEqual(['note']); // the server keeps what it hides
    model.setField('note', 'Back on Monday');
    expect(changedFields(model)).toStrictEqual({ note: 'Back on Monday' });
  });
});

function changedFields(model: FormModel): unknown {
  return model.patch().fields;
}

describe('whom it’s for', () => {
  async function fresh(actions: string[], init = {}, change = (read: Timeline) => read) {
    const read = change(formRead({ actions: actions as never }));
    const model = new FormModel({ controller: serving(read).controller, timeline: read, init, now: NOW });
    await model.load();
    return model;
  }

  it('shows only with book_others', async () => {
    expect((await fresh(['book'])).showFor).toBe(false);
    expect((await fresh(['book', 'book_others'])).showFor).toBe(true);
  });

  it('offers me, the workspace’s people, and nobody', async () => {
    const model = await fresh(['book', 'book_others']);
    expect(model.forChoices).toEqual([
      { value: 'alice', code: 'ui.form.me' },
      { value: 'ana', label: 'Ana' },
      { value: 'ben', label: 'Ben' },
      { value: null, code: 'ui.form.nobody' },
    ]);
  });

  it('follows the resources as the server would, until the user picks someone', async () => {
    const model = await fresh(['book', 'book_others'], { bookingTypeId: LEAVE });
    expect(model.bookedFor).toBe('alice');
    model.setResources([ANA]);
    expect(model.bookedFor).toBe('ana');
    model.setResources([ANA, BEN]);
    expect(model.bookedFor).toBe('alice');
    expect(model.draft.bookedFor).toBeUndefined(); // the server decides
    model.setBookedFor('ben');
    model.setResources([ANA]);
    expect([model.bookedFor, model.draft.bookedFor]).toEqual(['ben', 'ben']);
    model.setBookedFor(null);
    expect(model.bookedFor).toBeNull();
  });

  it('is nobody’s on a person without an account, as the server decides it', async () => {
    const model = await fresh(['book', 'book_others'], { bookingTypeId: LEAVE }, (read) => ({
      ...read,
      resources: read.resources.map((one) =>
        one.id === BEN ? { ...one, resource_type_id: 'staff', user_id: null } : one,
      ),
      resource_types: [{ id: 'staff', name: 'Staff', people: true } as Timeline['resource_types'][number]],
    }));
    model.setResources([BEN]);
    expect(model.bookedFor).toBeNull();
    expect(model.draft.bookedFor).toBeUndefined();
    model.setResources([SCOPE]);
    expect(model.bookedFor).toBe('alice');
  });

  it('keeps a stored value that isn’t among the choices, by the name the read has for them', async () => {
    const read = {
      ...formRead({ actions: ['book', 'book_others'], bookings: [storedBooking({ booked_for: 'zoe' })] }),
      users: [{ id: 'zoe', display_name: 'Zoe Zimmer' }],
    };
    const model = new FormModel({
      controller: serving(read).controller,
      timeline: read,
      init: { bookingId: B1 },
      now: NOW,
    });
    await model.load();
    expect(model.forChoices.at(-1)).toEqual({ value: 'zoe', label: 'Zoe Zimmer' });
  });

  it('shows a stored value nobody has a name for by its id', async () => {
    const read = formRead({ actions: ['book', 'book_others'], bookings: [storedBooking({ booked_for: 'zoe' })] });
    const model = new FormModel({
      controller: serving(read).controller,
      timeline: read,
      init: { bookingId: B1 },
      now: NOW,
    });
    await model.load();
    expect(model.bookedFor).toBe('zoe');
    expect(model.forChoices.at(-1)).toEqual({ value: 'zoe', label: 'zoe' });
  });

  it('calls somebody without an account a visitor', async () => {
    const guest = 'open-scheduler:guest:0190';
    const read = formRead({ actions: ['book', 'book_others'], bookings: [storedBooking({ booked_for: guest })] });
    const model = new FormModel({
      controller: serving(read).controller,
      timeline: read,
      init: { bookingId: B1 },
      now: NOW,
    });
    await model.load();
    expect(model.forChoices.at(-1)).toEqual({ value: guest, code: 'ui.visitor' });
  });
});

describe('confirm now', () => {
  async function fresh(actions: string[], bookingTypeId: string) {
    const read = formRead({ actions: actions as never });
    const model = new FormModel({
      controller: serving(read).controller,
      timeline: read,
      init: { bookingTypeId, resources: [{ resourceId: ANA }] },
      now: NOW,
    });
    await model.load();
    return model;
  }

  it('shows for a type that needs approval, to a user who may approve', async () => {
    expect((await fresh(['book', 'approve'], LEAVE)).showConfirm).toBe(true);
    expect((await fresh(['book'], LEAVE)).showConfirm).toBe(false);
    expect((await fresh(['book', 'approve'], LAB)).showConfirm).toBe(false);
  });

  it('sends status confirmed when ticked', async () => {
    const model = await fresh(['book', 'approve'], LEAVE);
    model.setField('reason', 'Doctor');
    model.setConfirm(true);
    expect(model.draft.confirm).toBe(true);
    expect(model.input().status).toBe('confirmed');
  });
});

describe('someone else changed it (412, spec §4.4)', () => {
  it('keeps the input, loads the new version, says so, and saves again against it', async () => {
    const theirs = storedBooking({ version: 5, description: 'Their text' });
    let patches = 0;
    const { controller, requests } = serving(formRead(), (request) => {
      if (request.method === 'GET' && request.url.endsWith(`/v1/bookings/${B1}`)) return json(theirs);
      if (request.method !== 'PATCH' || new URL(request.url).searchParams.has('dry_run')) return undefined;
      patches += 1;
      if (patches === 1) {
        return json(
          { status: 412, title: 'Precondition Failed', code: 'version_mismatch', detail: 'x', params: {} },
          412,
        );
      }
      return json({
        ...storedBooking({ version: 6, description: 'Their text', start: '2027-01-18T08:30:00Z' }),
        warnings: [],
      });
    });
    const model = new FormModel({ controller, timeline: formRead(), init: { bookingId: B1 }, now: NOW });
    await model.load();
    model.setPicker('start', { date: '2027-01-18', time: '09:30' });
    const first = await model.save();
    expect(first.ok).toBe(false);
    expect(model.saveProblem?.code).toBe('ui.form.changed_elsewhere');
    expect(model.stored?.version).toBe(5);
    expect(model.draft.description).toBe('Their text');
    expect(model.draft.start.toISOString()).toBe('2027-01-18T08:30:00.000Z');
    expect(model.patch()).toStrictEqual({ start: '2027-01-18T08:30:00.000Z' });
    const second = await model.save();
    expect(second.ok).toBe(true);
    const sent = requests.filter(
      (request) => request.method === 'PATCH' && !new URL(request.url).searchParams.has('dry_run'),
    );
    expect(sent.map((request) => request.headers.get('if-match'))).toEqual(['"3"', '"5"']);
  });
});

describe('someone else changed it, for the status buttons and Delete', () => {
  const stale = () =>
    json({ status: 412, title: 'Precondition Failed', code: 'version_mismatch', detail: 'x', params: {} }, 412);

  it('sends the version the form shows, and a 412 loads the new one as Save does', async () => {
    const theirs = storedBooking({ version: 5, description: 'Their text' });
    const sent: (string | null)[] = [];
    const { controller } = serving(formRead(), (request) => {
      const path = new URL(request.url).pathname;
      if (request.method === 'GET' && path.endsWith(`/v1/bookings/${B1}`)) return json(theirs);
      if (request.method !== 'POST' || !path.endsWith('/cancel')) return undefined;
      sent.push(request.headers.get('if-match'));
      return sent.length === 1 ? stale() : json(storedBooking({ version: 6, status: 'cancelled' }));
    });
    const model = new FormModel({ controller, timeline: formRead(), init: { bookingId: B1 }, now: NOW });
    await model.load();
    const first = await model.act('cancel');
    expect(first.ok).toBe(false);
    expect(model.saveProblem?.code).toBe('ui.form.changed_elsewhere');
    expect(model.stored?.version).toBe(5); // their version, shown
    expect((await model.act('cancel')).ok).toBe(true);
    expect(sent).toEqual(['"3"', '"5"']); // not the version the view loaded, again and again
  });

  it('deletes against the version the form shows after a 412 on save', async () => {
    const theirs = storedBooking({ version: 5, description: 'Their text' });
    const deletes: (string | null)[] = [];
    const { controller } = serving(formRead(), (request) => {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname.endsWith(`/v1/bookings/${B1}`)) return json(theirs);
      if (request.method === 'PATCH' && !url.searchParams.has('dry_run')) return stale();
      if (request.method !== 'DELETE') return undefined;
      deletes.push(request.headers.get('if-match'));
      return new Response(null, { status: 204 });
    });
    const model = new FormModel({ controller, timeline: formRead(), init: { bookingId: B1 }, now: NOW });
    await model.load();
    model.setDescription('Mine');
    expect((await model.save()).ok).toBe(false);
    expect((await model.remove()).ok).toBe(true);
    expect(deletes).toEqual(['"5"']);
  });
});

describe('after saving', () => {
  it('shows the new booking as stored: nothing more to save until the next change', async () => {
    const { controller } = serving(formRead(), (request) =>
      request.method === 'POST' && !new URL(request.url).searchParams.has('dry_run')
        ? json({ ...storedBooking({ id: 'b-new', version: 1 }), warnings: [], usage: [] }, 201)
        : undefined,
    );
    const model = new FormModel({
      controller,
      timeline: formRead(),
      init: { resources: [{ resourceId: SCOPE }] },
      now: NOW,
    });
    await model.load();
    await model.save();
    expect(model.stored?.id).toBe('b-new');
    expect(model.stored).not.toHaveProperty('warnings');
    expect([model.changed, model.readOnly]).toEqual([false, false]);
    model.setDescription('More');
    expect(model.patch()).toStrictEqual({ description: 'More' });
  });
});

describe('status actions (spec §4.6)', () => {
  const requested = storedBooking({ status: 'requested' });

  async function editing(allowed: string[], status: 'requested' | 'confirmed' = 'requested', readOnly = false) {
    const booking = storedBooking({ status });
    const read = formRead({ bookings: [booking], allowed: { [B1]: allowed as never } });
    const served = serving(read, (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/approve')) return json({ ...requested, status: 'confirmed', version: 4 });
      if (path.endsWith('/decline')) return json({ ...requested, status: 'declined', version: 4 });
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      return undefined;
    });
    const model = new FormModel({
      controller: served.controller,
      timeline: read,
      init: { bookingId: B1 },
      readOnly,
      now: NOW,
    });
    await model.load();
    return { model, requests: served.requests };
  }

  it('offers what the status and the user’s rights allow, even when the form is read-only for lack of update', async () => {
    expect((await editing(['approve', 'cancel', 'delete'])).model.statusActions).toEqual([
      'approve',
      'decline',
      'cancel',
      'delete',
    ]);
    const { model } = await editing(['approve']);
    expect([model.readOnly, model.statusActions]).toEqual([true, ['approve', 'decline']]);
    expect((await editing(['approve', 'cancel'], 'confirmed')).model.statusActions).toEqual(['cancel']);
    expect((await editing(['approve', 'delete'], 'requested', true)).model.statusActions).toEqual([]);
  });

  it('approves with the comment, then shows the confirmed booking', async () => {
    const { model, requests } = await editing(['approve', 'update']);
    const result = await model.act('approve', 'Fine');
    expect(result.ok).toBe(true);
    const sent = requests.find((request) => request.url.endsWith('/approve'));
    expect(await sent?.json()).toStrictEqual({ comment: 'Fine' });
    expect([model.stored?.status, model.statusActions]).toEqual(['confirmed', []]);
  });

  it('declines: the booking leaves the read, so the form only shows it', async () => {
    const { model } = await editing(['approve', 'update']);
    await model.act('decline');
    expect([model.stored?.status, model.readOnly, model.statusActions]).toEqual(['declined', true, []]);
  });

  it('checks out, then offers Return with release before the end, then nothing', async () => {
    const booking = storedBooking({ status: 'confirmed' });
    const out = { ...booking, checked_out_at: '2027-01-18T07:10:00Z', checked_out_by: ANA, version: 4 };
    const read = formRead({ bookings: [booking], allowed: { [B1]: ['check_out'] } });
    const served = serving(read, (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/check-out')) return json(out);
      if (path.endsWith('/return')) return json({ ...out, returned_at: '2027-01-18T07:12:00Z', version: 5 });
      return undefined;
    });
    const model = new FormModel({ controller: served.controller, timeline: read, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect([model.statusActions, model.releasable]).toEqual([['check_out'], false]);
    expect((await model.handover('check_out')).ok).toBe(true);
    expect([model.stored?.checked_out_by, model.statusActions, model.releasable]).toEqual([ANA, ['return'], true]);
    expect((await model.handover('return', { release: true })).ok).toBe(true);
    const sent = served.requests.find((request) => request.url.endsWith('/return'));
    expect(sent?.headers.get('if-match')).toBe('"4"');
    expect(await sent?.json()).toStrictEqual({ release: true });
    expect([model.statusActions, model.releasable]).toEqual([[], false]);
  });

  it('offers Check out only from a day before the start', async () => {
    const booking = storedBooking({ status: 'confirmed', start: '2027-01-20T08:00:00Z', end: '2027-01-20T10:00:00Z' });
    const read = formRead({ bookings: [booking], allowed: { [B1]: ['check_out'] } });
    const served = serving(read, () => undefined);
    const model = new FormModel({ controller: served.controller, timeline: read, init: { bookingId: B1 }, now: NOW });
    await model.load();
    expect(model.statusActions).toEqual([]);
  });

  it('deletes', async () => {
    const { model, requests } = await editing(['delete', 'update']);
    const result = await model.remove();
    expect(result).toEqual({ ok: true, id: B1 });
    expect(requests.some((request) => request.method === 'DELETE')).toBe(true);
    expect([model.deleted, model.readOnly, model.statusActions]).toEqual([true, true, []]);
  });
});
