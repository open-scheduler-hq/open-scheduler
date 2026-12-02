import { describe, expect, it } from 'vitest';
import { toSchedulerData } from '../src/timeline/mapping';
import { B1, booking, GROUP, R1, R2, R3, R4, TYPE, timeline } from './fixtures';

describe('toSchedulerData', () => {
  it('builds the tree from the nodes in position order; groups are not bookable', () => {
    const { resources } = toSchedulerData(timeline());
    expect(resources.map((row) => [row.id, row.name, row.bookable])).toEqual([
      [GROUP, 'Imaging', false],
      [R3, 'Ana', true],
    ]);
    expect(resources[0]?.children?.map((row) => [row.id, row.name, row.bookable, row.nodeId])).toEqual([
      [R2, 'Microscope 2', true, 'n-r2'],
      [R1, 'Microscope 1', true, 'n-r1'],
    ]);
    expect(resources[1]?.children?.map((row) => row.id)).toEqual([R4]);
    expect(resources[0]?.expanded).toBe(true);
    expect(resources[0]?.children?.[0]).not.toHaveProperty('children');
  });

  it('makes one event per booking and one assignment per booking resource', () => {
    const { events, assignments } = toSchedulerData(timeline());
    const event = events.find((row) => row.id === B1);
    expect(event).toMatchObject({
      name: 'Instrument time',
      eventColor: '#ff0000',
      bookingTypeId: TYPE,
      version: 3,
      description: 'Calibration',
      busy: false,
    });
    expect(event?.startDate).toEqual(new Date('2026-12-14T09:00:00Z'));
    expect(event?.endDate).toEqual(new Date('2026-12-14T11:00:00Z'));
    expect(assignments.filter((row) => row.eventId === B1)).toEqual([
      { id: `${B1}:${R1}`, eventId: B1, resourceId: R1, amount: null },
      { id: `${B1}:${R2}`, eventId: B1, resourceId: R2, amount: 50 },
    ]);
  });

  it('turns busy blocks into grey events that cannot be dragged, resized or edited', () => {
    const { events, assignments } = toSchedulerData(timeline(), { busyName: 'Busy' });
    expect(events.find((row) => row.id === 'busy:0')).toEqual({
      id: 'busy:0',
      name: 'Busy',
      startDate: new Date('2026-12-14T08:00:00Z'),
      endDate: new Date('2026-12-14T12:00:00Z'),
      draggable: false,
      resizable: false,
      readOnly: true,
      cls: 'os-busy',
      busy: true,
      load: 50,
    });
    expect(assignments.find((row) => row.eventId === 'busy:0')).toEqual({
      id: 'busy:0',
      eventId: 'busy:0',
      resourceId: R3,
      amount: 50,
    });
  });

  it('skips nodes whose resource is missing from the response', () => {
    const data = timeline();
    data.resources = data.resources.filter((resource) => resource.id !== R4);
    expect(toSchedulerData(data).resources[1]).not.toHaveProperty('children');
  });

  it('gives a booking of an unknown type an empty name and no color', () => {
    const data = timeline();
    data.bookings = [booking({ booking_type_id: 'gone' })];
    expect(toSchedulerData(data).events[0]).toMatchObject({ name: '', eventColor: undefined });
  });
});
