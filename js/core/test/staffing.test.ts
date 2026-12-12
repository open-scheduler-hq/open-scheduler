/**
 * Staffing in the core (M8 spec §7; part F plan decisions 9–12): a tentative booking's class and row, the filter's
 * "Hide tentative", a draft's flag, archived types left out of a new booking, and utilization's tentative share.
 */
import { describe, expect, it } from 'vitest';
import type { BookingType, UtilizationValue } from '../src/api/types';
import { changedPatch, createInput, newDraft, rebaseDraft, storedDraft, switchType } from '../src/form/draft';
import { createTranslator } from '../src/i18n';
import { cleanFilter, compileFilter, type FilterBooking, filterParts, textFieldKeys } from '../src/timeline/filter';
import { toSchedulerData } from '../src/timeline/mapping';
import { groupUtilization, utilizationText } from '../src/timeline/utilization';
import { bookingRow, listMatcher } from '../src/views/list';
import { B1, booking, R1, TYPE, timeline } from './fixtures';

const base = timeline().booking_types[0] as BookingType;
const type = (overrides: Partial<BookingType>): BookingType => ({ ...base, ...overrides });
const context = { userId: 'alice', textFields: new Set<string>() };
const at = (iso: string) => new Date(iso);

describe('a tentative booking on the timeline, the calendar and the list', () => {
  it('is drawn with os-tentative, beside os-pending, and its row says so', () => {
    const data = timeline();
    data.bookings = [
      booking({ tentative: true }),
      booking({ id: 'b2', status: 'requested', tentative: true }),
      booking({ id: 'b3' }),
    ];
    const { events } = toSchedulerData(data);
    expect(events.filter((row) => !row.busy).map((row) => [row.id, row.cls, row.tentative])).toEqual([
      [B1, 'os-tentative', true],
      ['b2', 'os-pending os-tentative', true],
      ['b3', '', false],
    ]);
  });

  it('gives a list row its flag', () => {
    const data = timeline();
    const options = { zone: 'UTC', locale: 'en', privateName: 'Private' };
    expect(bookingRow(data, booking({ tentative: true }), options).tentative).toBe(true);
    expect(bookingRow(data, booking(), options).tentative).toBe(false);
  });
});

describe('"Hide tentative" (part F plan decision 12)', () => {
  const firm: FilterBooking = { kind: 'booking', bookingTypeId: TYPE, resourceUserIds: [null], tentative: false };
  const maybe: FilterBooking = { ...firm, tentative: true };

  it('hides tentative bookings alone, and with "Only mine"', () => {
    const alone = compileFilter({ hideTentative: true }, context);
    expect(alone.active).toBe(true);
    expect([alone.bookingShown(firm), alone.bookingShown(maybe)]).toEqual([true, false]);
    const both = compileFilter({ hideTentative: true, mine: true }, context);
    expect(both.bookingShown({ ...maybe, createdBy: 'alice' })).toBe(false);
    expect(both.bookingShown({ ...firm, createdBy: 'alice' })).toBe(true);
    expect(both.bookingShown({ kind: 'block', resourceUserIds: [] })).toBe(true);
  });

  it('counts as a part, and a page’s filter keeps it only when true', () => {
    expect(filterParts({ hideTentative: true })).toBe(1);
    expect(filterParts({ hideTentative: false })).toBe(0);
    expect(cleanFilter({ hideTentative: true })).toEqual({ hideTentative: true });
    expect(cleanFilter({ hideTentative: false })).toEqual({});
    expect(cleanFilter({ hideTentative: 'yes' })).toEqual({});
  });

  it('hides a tentative list row, even with nothing else in use', () => {
    const data = timeline();
    const options = { zone: 'UTC', locale: 'en', privateName: 'Private' };
    const matches = listMatcher(
      compileFilter({ hideTentative: true }, { userId: 'alice', textFields: textFieldKeys(data) }),
      data,
    );
    expect(matches(bookingRow(data, booking({ tentative: true }), options))).toBe(false);
    expect(matches(bookingRow(data, booking(), options))).toBe(true);
  });
});

describe('a draft’s tentative flag (part F plan decisions 11, 11a)', () => {
  const open = type({ id: 'open', tentative: true });
  const firmOnly = type({ id: 'firm' });
  const closed = type({ id: 'closed', archived: true, tentative: true });
  const times = { start: at('2027-01-18T08:00:00Z'), end: at('2027-01-18T09:00:00Z') };

  it('starts firm, on the first type that isn’t archived, even when asked for an archived one', () => {
    expect(newDraft([closed, open], times)).toMatchObject({ bookingTypeId: 'open', tentative: false });
    expect(newDraft([closed, open], { ...times, bookingTypeId: 'closed' }).bookingTypeId).toBe('open');
    expect(newDraft([closed], times).bookingTypeId).toBe('');
  });

  it('is sent on a create only when set, and on an update only when changed', () => {
    const draft = newDraft([open], { ...times, resources: [{ resourceId: R1 }] });
    expect(createInput(draft)).not.toHaveProperty('tentative');
    expect(createInput({ ...draft, tentative: true }).tentative).toBe(true);
    const stored = booking({ booking_type_id: 'open', tentative: true });
    const kept = storedDraft(stored);
    expect(kept.tentative).toBe(true);
    expect(changedPatch(kept, stored)).not.toHaveProperty('tentative');
    expect(changedPatch({ ...kept, tentative: false }, stored)).toEqual({ tentative: false });
    expect(changedPatch(storedDraft(booking()), booking())).toEqual({});
  });

  it('is cleared by switching to a type without it, and kept by one with it', () => {
    const draft = { ...newDraft([open], times), tentative: true };
    expect(switchType(draft, firmOnly, 'UTC').tentative).toBe(false);
    expect(switchType(draft, type({ id: 'other', tentative: true }), 'UTC').tentative).toBe(true);
  });

  it('keeps the user’s flag over someone else’s newer version', () => {
    const base = storedDraft(booking());
    const mine = { ...base, tentative: true };
    const theirs = { ...base, description: 'Moved' };
    expect(rebaseDraft(mine, base, theirs)).toMatchObject({ tentative: true, description: 'Moved' });
    expect(rebaseDraft(base, base, { ...base, tentative: true }).tentative).toBe(true);
  });
});

describe('utilization’s tentative share (part F plan decision 9)', () => {
  const value = (booked: number, tentative: number): UtilizationValue => ({
    state: 'working',
    present: 8,
    available: 8,
    booked,
    ratio: booked / 8,
    tentative,
  });

  it('adds up in a group, shown only when some member has it', () => {
    const [both] = groupUtilization([[value(4, 2)], [value(6, 0)]]);
    expect(both).toMatchObject({ booked: 10, tentative: 2 });
    const [none] = groupUtilization([[value(4, 0)], [value(6, 0)]]);
    expect(none).not.toHaveProperty('tentative');
  });

  it('says how much of what is booked is tentative in the hover, as the band shows it (review 362)', () => {
    const alice = { name: 'Alice', capacity: 100, unit: '%' };
    expect(utilizationText(createTranslator('en'), alice, 'Mon', value(6.4, 1.6))).toBe(
      'Alice, Mon: 80 of 100 % booked (80%), of which 25% tentative',
    );
    expect(utilizationText(createTranslator('de'), alice, 'Mo.', value(6.4, 1.6))).toBe(
      'Alice, Mo.: 80 von 100 % gebucht (80\u00a0%), davon 25\u00a0% vorläufig',
    );
    expect(utilizationText(createTranslator('en'), alice, 'Mon', value(6, 0))).toBe(
      'Alice, Mon: 75 of 100 % booked (75%)',
    );
    expect(utilizationText(createTranslator('en'), { name: 'Team' }, 'Mon', value(6, 2))).toBe(
      'Team, Mon: 75% booked, of which 33% tentative',
    );
  });
});
