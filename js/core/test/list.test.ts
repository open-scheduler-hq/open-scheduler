import { describe, expect, it } from 'vitest';
import type { Booking, BookingType, FieldDef, Timeline } from '../src/api/types';
import { compileFilter, type Filter, textFieldKeys } from '../src/timeline/filter';
import { treeRows } from '../src/timeline/grouping';
import {
  bookingRow,
  handsOver,
  type ListOptions,
  listColumns,
  listMatcher,
  listMatches,
  listRows,
  listWindow,
  privateRow,
  stepWindow,
} from '../src/views/list';
import { B1, booking, R1, R2, R3, R4, resourceType, TYPE, timeline, WS } from './fixtures';

const B2 = '0193a0a0-0000-7000-8000-0000000000d2';
const B3 = '0193a0a0-0000-7000-8000-0000000000d3';
const AWAY = '0193a0a0-0000-7000-8000-0000000000b2';
const OPTIONS: ListOptions = { zone: 'UTC', locale: 'en', privateName: 'Private' };

function field(key: string, type: string, extra: Partial<FieldDef> = {}): FieldDef {
  return {
    key,
    label: key.toUpperCase(),
    description: null,
    type,
    required: false,
    options: null,
    private: false,
    settings: null,
    ...extra,
  };
}

/** The fixture's read with people, a day type, and fields. */
function read(): Timeline {
  const base = timeline();
  const [instrument] = base.booking_types as [BookingType];
  const away: BookingType = {
    ...instrument,
    id: AWAY,
    name: 'Vacation',
    color: '#00ff00',
    granularity: 'day',
    field_defs: [
      field('reason', 'select', { label: 'Why', options: [{ value: 'rest', label: 'Rest' }] }),
      field('note', 'text'),
    ],
  };
  return {
    ...base,
    workspace: { ...base.workspace, time_zone: 'Europe/Berlin' },
    resource_types: [resourceType('0193a0a0-0000-7000-8000-0000000000e1')],
    resources: base.resources.map((resource) =>
      resource.id === R3 ? { ...resource, capacity: 10, user_id: 'ana' } : resource,
    ),
    booking_types: [
      {
        ...instrument,
        field_defs: [
          field('reason', 'text', { label: 'Purpose' }),
          field('sterile', 'boolean'),
          field('due', 'date'),
          field('tags', 'select', {
            options: [
              { value: 'a', label: 'Alpha' },
              { value: 'b', label: 'Beta' },
            ],
          }),
        ],
      },
      away,
    ],
    users: [
      { id: 'alice', display_name: 'Alice' },
      { id: 'bob', display_name: 'Bob' },
    ],
  };
}

describe('listRows', () => {
  it('names resources in tree order, with an amount when it isn’t the full capacity, in the type’s unit', () => {
    const b = booking({
      resources: [
        { resource_id: R1, amount: null },
        { resource_id: R3, amount: 4 },
        { resource_id: R2, amount: 40 },
      ],
    });
    const row = bookingRow(read(), b, OPTIONS);
    expect(row.resources).toBe('Microscope 2 (40 %), Microscope 1, Ana (4 %)');
    expect(row.resourceIds).toEqual([R2, R1, R3]);
    const full = bookingRow(read(), booking({ resources: [{ resource_id: R2, amount: 100 }] }), OPTIONS);
    expect(full.resources).toBe('Microscope 2');
  });

  it('says the amount’s unit in the reader’s language, in the singular for one', () => {
    const data = read();
    const [type] = data.resource_types;
    if (!type) throw new Error('no type');
    type.capacity_unit = 'seats';
    type.capacity_unit_texts = { en: { one: 'seat', other: 'seats' }, de: { one: 'Platz', other: 'Plätze' } };
    const said = (amount: number, locale: string) =>
      bookingRow(data, booking({ resources: [{ resource_id: R2, amount }] }), { ...OPTIONS, locale }).resources;
    expect(said(1, 'en')).toBe('Microscope 2 (1 seat)');
    expect(said(2, 'en')).toBe('Microscope 2 (2 seats)');
    expect(said(1, 'de')).toBe('Microscope 2 (1 Platz)');
    expect(said(2, 'de')).toBe('Microscope 2 (2 Plätze)');
  });

  it('shows times in the display zone, and a day type’s first and last days in the workspace’s zone', () => {
    const timed = bookingRow(read(), booking(), { ...OPTIONS, zone: 'America/New_York' });
    expect(timed.start).toEqual(new Date(2026, 11, 14, 4, 0));
    expect(timed.startText).toMatch(/Dec 14, 2026.*4:00/);
    expect(timed.endText).toMatch(/Dec 14, 2026.*6:00/);
    const vacation = booking({
      booking_type_id: AWAY,
      start: '2026-12-13T23:00:00Z',
      end: '2026-12-15T23:00:00Z',
    });
    const days = bookingRow(read(), vacation, { ...OPTIONS, zone: 'America/New_York' });
    expect([days.startText, days.endText]).toEqual(['Dec 14, 2026', 'Dec 15, 2026']);
    expect([days.typeName, days.color]).toEqual(['Vacation', '#00ff00']);
  });

  it('writes its dates in the Gregorian calendar for a tag whose own calendar is another', () => {
    const thai = bookingRow(read(), booking(), { ...OPTIONS, locale: 'th-TH' });
    expect(thai.startText).toMatch(/2026/);
    expect(thai.startText).not.toMatch(/2569/); // the Buddhist year
  });

  it('shows a half-day type as days too, naming a half that ends or starts at noon', () => {
    const data = read();
    data.booking_types = data.booking_types.map((type) =>
      type.id === AWAY ? { ...type, granularity: 'half_day' as const } : type,
    );
    const halves = { ...OPTIONS, zone: 'America/New_York', halfDays: { am: 'Morning', pm: 'Afternoon' } };
    // Berlin: from midnight on Dec 22 to noon on Dec 24, then from noon on Dec 24 to midnight on Dec 25.
    const morning = booking({ booking_type_id: AWAY, start: '2026-12-21T23:00:00Z', end: '2026-12-24T11:00:00Z' });
    const afternoon = booking({ booking_type_id: AWAY, start: '2026-12-24T11:00:00Z', end: '2026-12-24T23:00:00Z' });
    const first = bookingRow(data, morning, halves);
    const second = bookingRow(data, afternoon, halves);
    expect([first.startText, first.endText]).toEqual(['Dec 22, 2026', 'Dec 24, 2026 (Morning)']);
    expect([second.startText, second.endText]).toEqual(['Dec 24, 2026 (Afternoon)', 'Dec 24, 2026']);
    // Without the halves' names, a noon edge shows its time.
    const timed = bookingRow(data, morning, { ...OPTIONS, zone: 'Europe/Berlin' });
    expect(timed.endText).toMatch(/^Dec 24, 2026,? 12:00\sPM$/);
  });

  it('names For and Created by from the read’s people, else by id; a library id shows as it is', () => {
    const row = bookingRow(read(), booking({ booked_for: 'bob', created_by: 'carol' }), OPTIONS);
    expect([row.bookedFor, row.createdBy, row.bookedForId, row.createdById]).toEqual(['Bob', 'carol', 'bob', 'carol']);
    const plugin = bookingRow(read(), booking({ booked_for: null, created_by: 'plugin:ics' }), OPTIONS);
    expect([plugin.bookedFor, plugin.createdBy]).toEqual(['', 'plugin:ics']);
    const named = bookingRow(read(), booking({ booked_for: 'bob' }), { ...OPTIONS, nameOf: (id) => `#${id}` });
    expect(named.bookedFor).toBe('#bob');
  });

  it('shows the description’s first line and each field as its cell shows it', () => {
    const fields = { reason: 'Calibrate', sterile: true, due: '2027-01-05', tags: ['b', 'a', 'z'] };
    const row = bookingRow(read(), booking({ description: 'First line\nsecond', fields }), OPTIONS);
    expect(row.description).toBe('First line');
    expect(row.fields).toEqual({ reason: 'Calibrate', sterile: '✓', due: 'Jan 5, 2027', tags: 'Beta, Alpha, z' });
    const off = bookingRow(read(), booking({ fields: { sterile: false, tags: 'a' } }), OPTIONS);
    expect(off.fields).toEqual({ sterile: '', tags: 'Alpha' });
    const away = bookingRow(read(), booking({ booking_type_id: AWAY, fields: { reason: 'rest' } }), OPTIONS);
    expect(away.fields.reason).toBe('Rest');
  });

  it('names the resources a field refers to, and leaves out one the read doesn’t have', () => {
    const base = read();
    const [instrument] = base.booking_types as [BookingType];
    const defs = [field('spare', 'resource'), field('with', 'resource')];
    const named = { ...base, booking_types: [{ ...instrument, field_defs: defs }] };
    const nameOf = (id: string) => base.resources.find((resource) => resource.id === id)?.name;
    const row = bookingRow(named, booking({ fields: { spare: R2, with: [R3, B2] } }), OPTIONS);
    expect(row.fields).toEqual({ spare: nameOf(R2), with: nameOf(R3) });
  });

  it('carries what the user may do, the status and the series', () => {
    const row = bookingRow(read(), booking({ status: 'requested', series_id: 'S' }), OPTIONS);
    expect([row.kind, row.status, row.allowed, row.seriesId, row.version]).toEqual([
      'booking',
      'requested',
      ['update', 'delete', 'cancel'],
      'S',
      3,
    ]);
  });

  it('shows a private booking with its label and times only', () => {
    const block = {
      id: B3,
      resources: [{ resource_id: R1, amount: null }],
      start: '2026-12-14T09:00:00Z',
      end: '2026-12-14T10:00:00Z',
      label: '',
    };
    const row = privateRow(read(), block, OPTIONS);
    expect(row).toMatchObject({
      id: B3,
      kind: 'private',
      typeName: 'Private',
      resources: 'Microscope 1',
      bookedFor: '',
      description: '',
      fields: {},
      allowed: [],
    });
    expect(privateRow(read(), { ...block, label: 'Away' }, OPTIONS).typeName).toBe('Away');
  });

  it('names a private block of whole days in the workspace by its first and last day, as a day type’s row', () => {
    const block = {
      id: B3,
      resources: [{ resource_id: R1, amount: null }],
      start: '2027-06-20T22:00:00Z', // midnights in Berlin, the workspace's zone
      end: '2027-06-22T22:00:00Z',
      label: '',
    };
    const days = privateRow(read(), block, OPTIONS);
    expect([days.startText, days.endText]).toEqual(['Jun 21, 2027', 'Jun 22, 2027']);
    // Times of day keep their times.
    const timed = privateRow(read(), { ...block, end: '2027-06-21T10:00:00Z' }, OPTIONS);
    expect([timed.startText, timed.endText]).toEqual(['Jun 20, 2027, 10:00 PM', 'Jun 21, 2027, 10:00 AM']);
  });

  it('lists the read’s bookings, then its private blocks', () => {
    const data = { ...read(), bookings: [booking(), booking({ id: B2 })] };
    data.private_bookings = [
      {
        id: B3,
        resources: [{ resource_id: R4, amount: null }],
        start: '2026-12-14T09:00:00Z',
        end: '2026-12-14T10:00:00Z',
        label: 'Away',
      },
    ];
    expect(listRows(data, OPTIONS).map((row) => [row.id, row.kind])).toEqual([
      [B1, 'booking'],
      [B2, 'booking'],
      [B3, 'private'],
    ]);
  });
});

describe('listColumns', () => {
  it('gives one column per custom key, labelled by the first type that has it, in the read’s order', () => {
    expect(listColumns(read()).map((column) => [column.key, column.label])).toEqual([
      ['reason', 'Purpose'],
      ['sterile', 'STERILE'],
      ['due', 'DUE'],
      ['tags', 'TAGS'],
      ['note', 'NOTE'],
    ]);
  });
});

describe('listWindow', () => {
  const today = new Date(2026, 11, 5);

  it('runs from today for 90 days without from and to', () => {
    const window = listWindow(null, null, today);
    expect([window.from, window.to, window.days, window.cut]).toEqual(['2026-12-05', '2027-03-04', 90, false]);
    expect([window.start, window.end]).toEqual([new Date(2026, 11, 5), new Date(2027, 2, 5)]);
  });

  it('includes `to`; one of them alone keeps 90 days', () => {
    expect(listWindow('2026-12-01', '2026-12-31', today)).toMatchObject({ days: 31, end: new Date(2027, 0, 1) });
    expect(listWindow('2027-01-01', null, today)).toMatchObject({ from: '2027-01-01', to: '2027-03-31' });
    expect(listWindow(null, '2027-01-31', today)).toMatchObject({ from: '2026-11-03', to: '2027-01-31' });
    expect(listWindow('2027-01-31', '2027-01-01', today)).toMatchObject({
      from: '2027-01-31',
      to: '2027-01-31',
      days: 1,
    });
    expect(listWindow('nonsense', 'nope', today)).toMatchObject({ from: '2026-12-05', days: 90 });
  });

  it('cuts a window over 400 days, and says so', () => {
    expect(listWindow('2026-01-01', '2028-12-31', today)).toMatchObject({ to: '2027-02-04', days: 400, cut: true });
  });

  it('moves by its length', () => {
    const window = listWindow('2026-12-01', '2026-12-31', today);
    expect(stepWindow(window, 1)).toMatchObject({ from: '2027-01-01', to: '2027-01-31', days: 31 });
    expect(stepWindow(window, -1)).toMatchObject({ from: '2026-10-31', to: '2026-11-30' });
  });
});

describe('listMatches (M5 spec §8.1, Decision 9)', () => {
  const data = read();
  const context = { userId: 'alice', textFields: textFieldKeys(data) };

  it('has a matcher for a whole pass, which reads the resources once and not again for each row', () => {
    let reads = 0;
    const counted: Timeline = {
      ...data,
      get resources() {
        reads += 1;
        return data.resources;
      },
    };
    const matches = listMatcher(compileFilter({ mine: true }, context), counted);
    const made = reads;
    const rows = Array.from({ length: 50 }, (_, index) =>
      bookingRow(data, booking({ created_by: 'bob', booked_for: index % 2 === 0 ? 'alice' : 'bob' }), OPTIONS),
    );
    expect(rows.filter(matches)).toHaveLength(25);
    expect(reads).toBe(made);
    expect(rows.map(matches)).toEqual(
      rows.map((row) => listMatches(compileFilter({ mine: true }, context), row, data)),
    );
  });

  it('keeps every row with no filter', () => {
    const row = bookingRow(data, booking(), OPTIONS);
    expect(listMatches(compileFilter({}, context), row, data)).toBe(true);
  });

  it('matches the type, "Only mine", a resource’s name or the description', () => {
    const row = bookingRow(
      data,
      booking({ booked_for: 'bob', created_by: 'bob', description: 'Calibration' }),
      OPTIONS,
    );
    const shows = (filter: Filter) => listMatches(compileFilter(filter, context), row, data);
    expect([shows({ bookingTypes: [TYPE] }), shows({ bookingTypes: [AWAY] })]).toEqual([true, false]);
    expect(shows({ mine: true })).toBe(false);
    expect([shows({ text: 'micro' }), shows({ text: 'CALIB' }), shows({ text: 'ana' })]).toEqual([true, true, false]);
  });

  it('keeps a private block while one of its resources’ rows would show by itself', () => {
    const block = privateRow(
      data,
      {
        id: B3,
        resources: [{ resource_id: R3, amount: null }],
        start: '2026-12-14T09:00:00Z',
        end: '2026-12-14T10:00:00Z',
        label: '',
      },
      OPTIONS,
    );
    const shows = (filter: Filter) => listMatches(compileFilter(filter, context), block, data);
    expect([
      shows({ text: 'ana' }),
      shows({ text: 'micro' }),
      shows({ mine: true }),
      shows({ bookingTypes: [] }),
    ]).toEqual([true, false, false, true]);
  });

  it('shows a row only when the timeline would show its booking on one of its rows (every case)', () => {
    const resources = [R1, R2, R3, R4];
    const subsets = (items: readonly string[]): string[][] => {
      const all: string[][] = [[]];
      for (const item of items) for (const subset of [...all]) all.push([...subset, item]);
      return all;
    };
    const rows = treeRows(data).flatMap(function flat(row): ReturnType<typeof treeRows> {
      return [row, ...(row.children ?? []).flatMap(flat)];
    });
    let cases = 0;
    let listedCases = 0;
    for (const chosen of subsets(resources).filter((subset) => subset.length > 0))
      for (const description of ['Calibration', 'Ana visit', ''])
        for (const bookedFor of ['alice', 'bob', null])
          for (const type of [TYPE, AWAY])
            for (const text of ['micro', 'scope 2', 'ana', 'ben', 'calib', 'zzz', ''])
              for (const mine of [false, true])
                for (const types of [undefined, [], [TYPE], [AWAY], [TYPE, AWAY]]) {
                  const b: Booking = booking({
                    booking_type_id: type,
                    description,
                    booked_for: bookedFor,
                    created_by: 'bob',
                    resources: chosen.map((id) => ({ resource_id: id, amount: null })),
                  });
                  const filter: Filter = { text, mine, ...(types ? { bookingTypes: types } : {}) };
                  const compiled = compileFilter(filter, context);
                  const listed = listMatches(compiled, bookingRow(data, b, OPTIONS), data);
                  // The timeline: the bar shows when the booking passes and one of its rows shows, given the bookings
                  // on it (this one at least).
                  const facts = {
                    kind: 'booking' as const,
                    bookingTypeId: type,
                    description,
                    bookedFor,
                    createdBy: 'bob',
                    resourceUserIds: chosen.map((id) => data.resources.find((r) => r.id === id)?.user_id ?? null),
                  };
                  const onTimeline =
                    compiled.bookingShown(facts) &&
                    rows.some(
                      (row) =>
                        row.resourceId !== null &&
                        chosen.includes(row.resourceId) &&
                        (!compiled.rowsActive ||
                          compiled.rowShown({ name: row.name, fields: row.fields, bookable: true }, [facts])),
                    );
                  cases += 1;
                  if (listed) listedCases += 1;
                  expect(!listed || onTimeline, JSON.stringify({ chosen, description, bookedFor, type, filter })).toBe(
                    true,
                  );
                  // And the converse with this booking alone on its rows: the list hides no booking the timeline shows.
                  expect(listed, JSON.stringify({ chosen, description, bookedFor, type, filter })).toBe(onTimeline);
                }
    expect(cases).toBe(15 * 3 * 3 * 2 * 7 * 2 * 5);
    expect(listedCases).toBeGreaterThan(0);
  }, 30_000); // thousands of cases: over the usual 5 s on a busy machine
});

describe('a workspace without people', () => {
  it('shows ids', () => {
    const data = { ...read(), users: [] };
    expect(bookingRow(data, booking({ booked_for: 'bob' }), OPTIONS).bookedFor).toBe('bob');
    expect(data.workspace.id).toBe(WS);
  });
});

describe('a request waiting at a stage (M8 spec §3.5)', () => {
  it('gives its row the stage it waits at, from its type', () => {
    const base = timeline();
    const [instrument] = base.booking_types as [BookingType];
    const staged: BookingType = {
      ...instrument,
      approval: 'required',
      approval_stages: [
        { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
        { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
      ],
    };
    const read = { ...base, booking_types: [staged] };
    const waiting = bookingRow(read, booking({ status: 'requested', approval_stage: 'hr' }), OPTIONS).waiting;
    expect(waiting).toEqual({ label: 'HR', index: 2, count: 2 });
    expect(bookingRow(read, booking({ status: 'confirmed' }), OPTIONS).waiting).toBeNull();
    expect(listRows({ ...read, bookings: [] }, OPTIONS)).toEqual([]);
  });
});

describe('a row’s handover', () => {
  it('says the loan’s state by the clock it is given, and none for a private block', () => {
    const out = { checked_out_at: '2026-12-14T08:55:00Z', end: '2026-12-14T11:00:00Z' };
    const options = { ...OPTIONS, now: new Date('2026-12-14T10:00:00Z') };
    expect(bookingRow(read(), booking(out), options).handover).toBe('checked_out');
    expect(bookingRow(read(), booking(out), { ...options, now: new Date('2026-12-15T00:00:00Z') }).handover).toBe(
      'overdue',
    );
    expect(bookingRow(read(), booking(), options).handover).toBe('none');
  });

  it('knows whether any of the read’s types hands over', () => {
    expect(handsOver(read())).toBe(false);
    const base = read();
    const types = base.booking_types.map((type, index) =>
      index === 0 ? { ...type, handover: 'staff' as const } : type,
    );
    expect(handsOver({ ...base, booking_types: types })).toBe(true);
  });
});
