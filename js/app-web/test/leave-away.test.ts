/** Who is away in a span (M10 spec §5.3): for "Off today" and an approval's "Also away then". */
import { describe, expect, it } from 'vitest';
import { awayIn } from '../src/products/leave/away';
import { leave, timelineOut } from './leave';

const day = { start: '2027-01-10T23:00:00Z', end: '2027-01-11T23:00:00Z' }; // Monday 11 January in Berlin
const names = (read: ReturnType<typeof timelineOut>, options?: Parameters<typeof awayIn>[2]) =>
  awayIn(read, day, options).map((item) => item.name);

describe('awayIn', () => {
  it('takes what overlaps, not what ends at its start or starts at its end', () => {
    const read = timelineOut({
      bookings: [
        leave('p-alice', '2027-01-07T23:00:00Z', '2027-01-10T23:00:00Z'),
        leave('p-ben', '2027-01-11T11:00:00Z', '2027-01-13T23:00:00Z'),
        leave('p-dan', '2027-01-11T23:00:00Z', '2027-01-12T23:00:00Z'),
      ],
    });
    expect(awayIn(read, day)).toEqual([
      { personId: 'p-ben', name: 'Ben', team: 'Engineering', label: 'Vacation', until: '2027-01-13', requested: false },
    ]);
  });

  it('shows a private absence only as its label, and says which leave is only requested', () => {
    const read = timelineOut({
      bookings: [leave('p-alice', day.start, day.end, { status: 'requested' })],
      private_bookings: [
        { id: 'x', resources: [{ resource_id: 'p-cleo', amount: 1 }], start: day.start, end: day.end, label: 'Away' },
      ] as never,
    });
    expect(awayIn(read, day)).toMatchObject([
      { name: 'Alice', label: 'Vacation', requested: true },
      { name: 'Cleo', label: 'Away', requested: false },
    ]);
  });

  it('keeps a person’s team, or for someone in none the others in none, without them', () => {
    const read = timelineOut({
      bookings: ['p-alice', 'p-ben', 'p-cleo', 'p-dan'].map((person) => leave(person, day.start, day.end)),
    });
    expect(names(read)).toEqual(['Alice', 'Ben', 'Cleo', 'Dan']);
    expect(names(read, { teamOf: 'p-alice' })).toEqual(['Ben']);
    expect(names(read, { teamOf: 'p-dan' })).toEqual([]);
  });

  it('lists a person once for two absences of the same kind, until the later one ends', () => {
    const read = timelineOut({
      bookings: [
        leave('p-ben', '2027-01-10T23:00:00Z', '2027-01-11T11:00:00Z'),
        leave('p-ben', '2027-01-11T11:00:00Z', '2027-01-12T23:00:00Z'),
        leave('p-ben', day.start, day.end, { booking_type_id: 't-unpaid' }),
      ],
    });
    expect(awayIn(read, day).map((item) => [item.label, item.until])).toEqual([
      ['Unpaid leave', '2027-01-11'],
      ['Vacation', '2027-01-12'],
    ]);
  });

  it('leaves out other bookings than leave and people the tree doesn’t hold', () => {
    const read = timelineOut({
      bookings: [
        leave('p-ben', day.start, day.end, { booking_type_id: 't-meeting' }),
        leave('p-gone', day.start, day.end),
      ],
    });
    expect(awayIn(read, day)).toEqual([]);
  });
});
