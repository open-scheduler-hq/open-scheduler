// @vitest-environment happy-dom
import { type EventModel, ProjectModel } from '@bryntum/scheduler-community';
import { describe, expect, it } from 'vitest';
import { putTimes } from '../src/times';

/** Bryntum's own engine, as in the timeline: one booking on one resource, committed. */
async function booked(start: Date, end: Date) {
  const project = new ProjectModel({
    eventsData: [{ id: 'b', name: 'Booking', startDate: start, endDate: end }],
    resourcesData: [{ id: 'r', name: 'Resource' }],
    assignmentsData: [{ id: 'a', eventId: 'b', resourceId: 'r' }],
  });
  await project.commitAsync();
  return { project, event: project.eventStore.getById('b') as EventModel };
}

const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute);

function times(event: EventModel): [Date, Date] {
  return [event.startDate as Date, event.endDate as Date];
}

describe('putTimes', () => {
  it("puts the server's days on a booking the editor just saved with its last day as the end", async () => {
    const { project, event } = await booked(at(14), at(16));
    // What Bryntum's editor writes as it saves a day type's booking: the fields, and the duration between them.
    event.set({ startDate: at(14), endDate: at(15), duration: 1 });
    await putTimes(project, event, at(14), at(16));
    expect(times(event)).toEqual([at(14), at(16)]);
  });

  it("keeps the end where the server has it when a resize's start lands elsewhere", async () => {
    const { project, event } = await booked(at(14, 8), at(14, 10));
    void event.setStartDate(at(14, 8, 30), false); // what Bryntum's resize writes
    await putTimes(project, event, at(14, 9), at(14, 10));
    expect(times(event)).toEqual([at(14, 9), at(14, 10)]);
  });

  it('changes only the start when only the start differs', async () => {
    const { project, event } = await booked(at(14, 8), at(14, 10));
    await putTimes(project, event, at(14, 9), at(14, 10));
    expect(times(event)).toEqual([at(14, 9), at(14, 10)]);
  });

  it('changes only the end when only the end differs', async () => {
    const { project, event } = await booked(at(14, 8), at(14, 10));
    await putTimes(project, event, at(14, 8), at(14, 12));
    expect(times(event)).toEqual([at(14, 8), at(14, 12)]);
  });

  it('puts a dropped booking where the server has it', async () => {
    const { project, event } = await booked(at(14, 8), at(14, 10));
    event.startDate = at(14, 11); // what Bryntum's drop writes: the start, keeping the duration
    await putTimes(project, event, at(14, 11, 30), at(14, 13, 30));
    expect(times(event)).toEqual([at(14, 11, 30), at(14, 13, 30)]);
  });

  it('moves a booking past its own end, and back before its start', async () => {
    const { project, event } = await booked(at(14, 8), at(14, 10));
    await putTimes(project, event, at(14, 12), at(14, 15));
    expect(times(event)).toEqual([at(14, 12), at(14, 15)]);
    await putTimes(project, event, at(14, 6), at(14, 7));
    expect(times(event)).toEqual([at(14, 6), at(14, 7)]);
  });

  it('leaves a booking whose times are the same as they are', async () => {
    const { project, event } = await booked(at(14, 8), at(14, 10));
    await putTimes(project, event, at(14, 8), at(14, 10));
    expect(times(event)).toEqual([at(14, 8), at(14, 10)]);
  });
});
