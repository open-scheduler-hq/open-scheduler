/** The booking form's draft (M5 spec §4): what a new booking sends, and what an edit sends of what changed. */
import { describe, expect, it } from 'vitest';
import type { BookingType } from '../src/api/types';
import {
  changedPatch,
  createInput,
  defaultBookedFor,
  fallbackText,
  fallbackValue,
  isComplete,
  newDraft,
  openTypes,
  privateKeys,
  rebaseDraft,
  saveLabel,
  storedDraft,
  switchType,
} from '../src/form/draft';
import { B1, booking, R1, R2, TYPE, timeline } from './fixtures';

const BERLIN = 'Europe/Berlin';
const at = (iso: string) => new Date(iso);
const base = timeline().booking_types[0] as BookingType;

function type(overrides: Partial<BookingType>): BookingType {
  return { ...base, ...overrides };
}

const meeting = type({
  id: 'meeting',
  granularity: 'minute',
  minute_step: 30,
  default_amount: 1,
  field_defs: [
    { key: 'room', label: 'Room', type: 'text', required: true },
    { key: 'agenda', label: 'Agenda', type: 'text', private: true, required: true },
  ],
});
const leave = type({
  id: 'leave',
  granularity: 'day',
  default_amount: null,
  approval: 'required',
  field_defs: [{ key: 'room', label: 'Room', type: 'text' }],
});

describe('a new booking', () => {
  it('starts with the type asked for, else the first, and its default amount', () => {
    const draft = newDraft([leave, meeting], {
      bookingTypeId: 'meeting',
      resources: [{ resourceId: R1 }, { resourceId: R2, amount: 3 }],
      start: at('2027-01-18T08:00:00Z'),
      end: at('2027-01-18T09:00:00Z'),
    });
    expect(draft.bookingTypeId).toBe('meeting');
    expect(draft.resources).toEqual([
      { resourceId: R1, amount: 1 },
      { resourceId: R2, amount: 3 },
    ]);
    expect(
      newDraft([leave, meeting], { start: at('2027-01-18T08:00:00Z'), end: at('2027-01-19T08:00:00Z') }).bookingTypeId,
    ).toBe('leave');
  });

  it('sends what was filled in, and whom it’s for only when the user chose', () => {
    const draft = {
      ...newDraft([meeting], {
        resources: [{ resourceId: R1 }],
        start: at('2027-01-18T08:00:00Z'),
        end: at('2027-01-18T09:00:00Z'),
      }),
      fields: { room: 'R1', agenda: '', extra: null },
      description: '  ',
    };
    expect(createInput(draft)).toStrictEqual({
      booking_type_id: 'meeting',
      start: '2027-01-18T08:00:00.000Z',
      end: '2027-01-18T09:00:00.000Z',
      resources: [{ resource_id: R1, amount: 1 }],
      fields: { room: 'R1' },
    });
    expect(createInput({ ...draft, bookedFor: null, confirm: true, overrideRules: true })).toMatchObject({
      booked_for: null,
      status: 'confirmed',
      override_rules: true,
    });
  });
});

describe('switching the type', () => {
  it('re-snaps the times, resets the amounts and keeps the fields both types have', () => {
    const draft = {
      ...newDraft([meeting], {
        resources: [{ resourceId: R1, amount: 5 }],
        start: at('2027-01-18T08:00:00Z'),
        end: at('2027-01-18T09:00:00Z'),
      }),
      fields: { room: 'R1', agenda: 'Plans' },
      confirm: true,
    };
    const switched = switchType(draft, leave, BERLIN);
    expect(switched.bookingTypeId).toBe('leave');
    expect(switched.resources).toEqual([{ resourceId: R1, amount: null }]);
    expect(switched.fields).toEqual({ room: 'R1' });
    expect([switched.start.toISOString(), switched.end.toISOString()]).toEqual([
      '2027-01-17T23:00:00.000Z',
      '2027-01-18T23:00:00.000Z',
    ]);
    expect(switched.confirm).toBe(true);
    expect(switchType(switched, meeting, BERLIN).confirm).toBe(false); // meetings need no approval
  });
});

describe('an edit', () => {
  const stored = booking({
    start: '2026-12-14T09:07:00Z', // off the grid
    end: '2026-12-14T11:00:00Z',
    fields: { room: 'R1', agenda: 'Secret' },
    booked_for: 'alice',
  });

  it('sends nothing when nothing changed, an untouched off-grid start included', () => {
    expect(changedPatch(storedDraft(stored), stored)).toStrictEqual({});
  });

  it('sends only what changed, and the fields whole', () => {
    const draft = { ...storedDraft(stored), end: at('2026-12-14T12:00:00Z'), fields: { room: 'R2', agenda: 'Secret' } };
    expect(changedPatch(draft, stored)).toStrictEqual({
      end: '2026-12-14T12:00:00.000Z',
      fields: { room: 'R2', agenda: 'Secret' },
    });
  });

  it('never sends a private field the user can’t see', () => {
    const hidden = new Set(['agenda']);
    const draft = { ...storedDraft({ ...stored, fields: { room: 'R1' } }), fields: { room: 'R2' } };
    expect(changedPatch(draft, { ...stored, fields: { room: 'R1' } }, hidden)).toStrictEqual({
      fields: { room: 'R2' },
    });
    expect(
      changedPatch({ ...storedDraft(stored), fields: { room: 'R1', agenda: 'Leaked?' } }, stored, hidden),
    ).toStrictEqual({});
  });

  it('sends whom it’s for only when the user changed it, and resources when they differ', () => {
    expect(changedPatch({ ...storedDraft(stored), bookedFor: 'alice' }, stored)).toStrictEqual({});
    expect(changedPatch({ ...storedDraft(stored), bookedFor: null }, stored)).toStrictEqual({ booked_for: null });
    const reordered = { ...storedDraft(stored), resources: [...storedDraft(stored).resources].reverse() };
    expect(changedPatch(reordered, stored)).toStrictEqual({});
    const halved = { ...storedDraft(stored), resources: [{ resourceId: R1, amount: 50 }] };
    expect(changedPatch(halved, stored)).toStrictEqual({ resources: [{ resource_id: R1, amount: 50 }] });
  });

  it('confirms and overrides only when asked', () => {
    expect(changedPatch({ ...storedDraft(stored), confirm: true, overrideRules: true }, stored)).toStrictEqual({
      status: 'confirmed',
      override_rules: true,
    });
  });

  it('reads the stored booking', () => {
    expect(storedDraft(stored)).toMatchObject({
      bookingTypeId: TYPE,
      bookedFor: undefined,
      description: 'Calibration',
    });
    expect(B1).toBe(stored.id);
  });
});

describe('private fields', () => {
  it('are the keys the type marks private', () => {
    expect(privateKeys(meeting)).toEqual(['agenda']);
    expect(privateKeys(leave)).toEqual([]);
    expect(privateKeys(undefined)).toEqual([]);
  });
});

describe('complete', () => {
  const draft = newDraft([meeting], {
    resources: [{ resourceId: R1 }],
    start: at('2027-01-18T08:00:00Z'),
    end: at('2027-01-18T09:00:00Z'),
  });

  it('needs a resource, times in order and every required field the user sees', () => {
    expect(isComplete(draft, meeting)).toBe(false);
    expect(isComplete({ ...draft, fields: { room: 'R1', agenda: 'x' } }, meeting)).toBe(true);
    expect(isComplete({ ...draft, fields: { room: 'R1' } }, meeting, new Set(['agenda']))).toBe(true);
    expect(isComplete({ ...draft, fields: { room: 'R1', agenda: 'x' }, resources: [] }, meeting)).toBe(false);
    expect(isComplete({ ...draft, fields: { room: 'R1', agenda: 'x' }, end: draft.start }, meeting)).toBe(false);
    expect(isComplete({ ...draft, fields: { room: 'R1', agenda: 'x' } }, leave)).toBe(false); // another type
  });

  it('takes No as the answer to a required yes or no, and waits for one', () => {
    const asks: BookingType = {
      ...meeting,
      field_defs: [{ key: 'insured', label: 'Insured', type: 'boolean', required: true }],
    };
    for (const fields of [{}, { insured: null }]) expect(isComplete({ ...draft, fields }, asks)).toBe(false);
    for (const insured of [true, false]) expect(isComplete({ ...draft, fields: { insured } }, asks)).toBe(true);
    expect(createInput({ ...draft, fields: { insured: false } }).fields).toEqual({ insured: false });
  });
});

describe('whom it’s for', () => {
  const users: Record<string, string> = { [R1]: 'bob' };
  const userOf = (id: string) => users[id] ?? null;

  it('is the user of the only resource that is a user, else the creator', () => {
    expect(defaultBookedFor([{ resourceId: R1, amount: null }], userOf, 'alice')).toBe('bob');
    expect(defaultBookedFor([{ resourceId: R2, amount: null }], userOf, 'alice')).toBe('alice');
    users[R2] = 'chris';
    expect(
      defaultBookedFor(
        [
          { resourceId: R1, amount: null },
          { resourceId: R2, amount: null },
        ],
        userOf,
        'alice',
      ),
    ).toBe('alice');
  });

  it('is nobody for a person without an account, unless another resource is a user', () => {
    const R3 = 'dana, without an account';
    const without = (id: string) => id === R3;
    const on = (...ids: string[]) =>
      defaultBookedFor(
        ids.map((resourceId) => ({ resourceId, amount: null })),
        (id) => (id === R1 ? 'bob' : null),
        'alice',
        without,
      );
    expect([on(R3), on(R2, R3), on(R1, R3), on(R2), on()]).toEqual([null, null, 'bob', 'alice', 'alice']);
  });
});

describe('the save button and the fallback editor', () => {
  it('reads “Send request” when the dry run says the booking would wait', () => {
    expect(saveLabel('requested')).toBe('request');
    expect(saveLabel('confirmed')).toBe('save');
    expect(saveLabel(undefined)).toBe('save');
  });

  it('sends the stored value unchanged, JSON as JSON, and any other text as a string', () => {
    const stored = { ticket: 'APO-7' };
    expect(fallbackValue(fallbackText(stored), stored, fallbackText(stored))).toBe(stored);
    expect(fallbackValue('{"a":1}', stored, fallbackText(stored))).toEqual({ a: 1 });
    expect(fallbackValue('APO-8', stored, fallbackText(stored))).toBe('APO-8');
    expect(fallbackText(undefined)).toBe('');
  });
});

describe('someone else’s change (412, spec §4.4)', () => {
  const ours = booking({ version: 3, description: 'Imaging', fields: { sample: 'S1', note: 'old' } });
  const theirs = booking({
    version: 4,
    description: 'Calibration',
    end: '2026-12-14T13:00:00Z',
    fields: { sample: 'S1', note: 'theirs', extra: 'x' },
  });

  it('keeps what the user changed and takes the rest from the new version', () => {
    const base = storedDraft(ours);
    const mine = { ...base, start: at('2026-12-14T09:30:00Z'), fields: { ...base.fields, sample: 'S2' } };
    const rebased = rebaseDraft(mine, base, storedDraft(theirs));
    expect(rebased.start).toEqual(at('2026-12-14T09:30:00Z'));
    expect(rebased.end).toEqual(at('2026-12-14T13:00:00Z'));
    expect(rebased.description).toBe('Calibration');
    expect(rebased.fields).toStrictEqual({ sample: 'S2', note: 'theirs', extra: 'x' });
  });

  it('keeps a field the user cleared, and the user’s picks of whom and confirming', () => {
    const base = storedDraft(ours);
    const mine = { ...base, fields: { sample: 'S1' }, bookedFor: 'ben', confirm: true };
    const rebased = rebaseDraft(mine, base, storedDraft(theirs));
    expect(rebased.fields).toStrictEqual({ sample: 'S1', extra: 'x' });
    expect([rebased.bookedFor, rebased.confirm]).toEqual(['ben', true]);
  });
});

describe('openTypes', () => {
  it('leaves out archived types and a kind’s prototype, which take no bookings (M10 spec §3.6)', () => {
    const types = [
      { id: 'a', archived: false, prototype: false },
      { id: 'b', archived: true, prototype: false },
      { id: 'c', archived: false, prototype: true },
      { id: 'd', archived: false },
    ];
    expect(openTypes(types).map((type) => type.id)).toEqual(['a', 'd']);
    const patterns = timeline().booking_types.map((type) => ({ ...type, kind: 'course', prototype: true }));
    const init = { start: new Date('2026-12-14T09:00:00Z'), end: new Date('2026-12-14T10:00:00Z') };
    expect(newDraft(patterns, { ...init, bookingTypeId: TYPE }).bookingTypeId).toBe('');
  });
});
