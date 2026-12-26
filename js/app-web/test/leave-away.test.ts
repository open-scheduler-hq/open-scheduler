/** Who is away in a span (M10 spec §5.3): for "Off today" and an approval's "Also away then". */
import { describe, expect, it } from 'vitest';
import { awayDays, awayIn } from '../src/products/leave/away';
import { resourceOut } from './admin';
import { LEAVE_WORKSPACE, leave, NODES, RESOURCES, timelineOut } from './leave';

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

  it('counts a team as the "most of a team away" rule does: everyone in it, its sub-teams too', () => {
    // Eve is in Platform, a team inside Engineering; Fay in Mobile, inside Platform.
    const nodes = [
      ...NODES,
      { id: 'n-platform', workspace_id: LEAVE_WORKSPACE, parent_id: 'n-eng', resource_id: null, label: 'Platform' },
      { id: 'n-mobile', workspace_id: LEAVE_WORKSPACE, parent_id: 'n-platform', resource_id: null, label: 'Mobile' },
      { id: 'n-eve', workspace_id: LEAVE_WORKSPACE, parent_id: 'n-platform', resource_id: 'p-eve', label: null },
      { id: 'n-fay', workspace_id: LEAVE_WORKSPACE, parent_id: 'n-mobile', resource_id: 'p-fay', label: null },
    ].map((node, position) => ({ position, ...node }));
    const resources = [
      ...RESOURCES,
      resourceOut({ id: 'p-eve', name: 'Eve', resource_type_id: 'type-person' }),
      resourceOut({ id: 'p-fay', name: 'Fay', resource_type_id: 'type-person' }),
    ];
    const read = timelineOut({
      nodes,
      resources,
      bookings: ['p-ben', 'p-cleo', 'p-dan', 'p-eve', 'p-fay'].map((person) => leave(person, day.start, day.end)),
    });
    expect(names(read, { teamOf: 'p-alice' })).toEqual(['Ben', 'Eve', 'Fay']);
    expect(awayIn(read, day, { teamOf: 'p-alice' }).map((item) => item.team)).toEqual([
      'Engineering',
      'Platform',
      'Mobile',
    ]);
    // Eve's team is Platform: Engineering's others aren't in it.
    expect(names(read, { teamOf: 'p-eve' })).toEqual(['Fay']);
    expect(names(read, { teamOf: 'p-fay' })).toEqual([]);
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

describe('awayDays', () => {
  const week = { start: '2027-01-17T23:00:00Z', end: '2027-01-24T23:00:00Z' }; // 18 to 24 January in Berlin

  it('names each person once with their days of the span, in the company’s zone', () => {
    const read = timelineOut({
      bookings: [
        // Two that follow each other are one; a third isn't; days outside the week aren't said.
        leave('p-ben', '2027-01-12T23:00:00Z', '2027-01-18T23:00:00Z'),
        leave('p-ben', '2027-01-18T23:00:00Z', '2027-01-20T11:00:00Z', { booking_type_id: 't-unpaid' }),
        leave('p-ben', '2027-01-21T23:00:00Z', '2027-01-22T23:00:00Z'),
        leave('p-alice', '2027-01-23T23:00:00Z', '2027-02-02T23:00:00Z'),
        leave('p-dan', '2027-01-24T23:00:00Z', '2027-01-25T23:00:00Z'),
      ],
    });
    expect(awayDays(read, week)).toEqual([
      { personId: 'p-alice', name: 'Alice', days: [{ first: '2027-01-24', last: '2027-01-24' }] },
      {
        personId: 'p-ben',
        name: 'Ben',
        days: [
          { first: '2027-01-18', last: '2027-01-20' },
          { first: '2027-01-22', last: '2027-01-22' },
        ],
      },
    ]);
  });

  it('counts private leave, but no mere request and nothing that isn’t leave', () => {
    const block = { id: 'x', resources: [{ resource_id: 'p-cleo', amount: 1 }], ...week, label: 'Away' };
    const read = timelineOut({
      bookings: [
        leave('p-alice', week.start, week.end, { status: 'requested' }),
        leave('p-ben', week.start, week.end, { booking_type_id: 't-meeting' }),
      ],
      private_bookings: [block] as never,
    });
    expect(awayDays(read, week).map((item) => item.name)).toEqual(['Cleo']);
  });
});
