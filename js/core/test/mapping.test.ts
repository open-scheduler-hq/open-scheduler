import { describe, expect, it } from 'vitest';
import { bookingRows, isShown, toSchedulerData } from '../src/timeline/mapping';
import { B1, blockedPeriod, booking, DEVICE, GROUP, R1, R2, R3, R4, resourceType, TYPE, timeline } from './fixtures';

const P1 = '0193a0a0-0000-5000-8000-0000000000f1'; // private blocks' ids are name-based
const P2 = '0193a0a0-0000-5000-8000-0000000000f2';
const O1 = '0193a0a0-0000-7000-8000-0000000000f3';
const OTHER_WS = '0193a0a0-0000-7000-8000-0000000000f4';
const OTHER_TYPE = '0193a0a0-0000-7000-8000-0000000000f5';
const OUTSIDE = '0193a0a0-0000-7000-8000-0000000000f6';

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

  it('gives each event its status, and marks a booking that waits for approval as pending', () => {
    const data = timeline();
    data.bookings = [booking(), booking({ id: 'b2', status: 'requested' })];
    const { events } = toSchedulerData(data);
    expect(events.filter((row) => !row.busy).map((row) => [row.id, row.status, row.cls])).toEqual([
      [B1, 'confirmed', ''],
      ['b2', 'requested', 'os-pending'],
    ]);
  });

  it('marks an occurrence of a series and gives it its series id, beside the pending class', () => {
    const data = timeline();
    data.bookings = [
      booking(),
      booking({ id: 'b2', series_id: 's1', recurrence_id: '2026-12-14T09:00:00Z' }),
      booking({ id: 'b3', status: 'requested', series_id: 's1', recurrence_id: '2026-12-21T09:00:00Z' }),
    ];
    const { events } = toSchedulerData(data);
    expect(events.filter((row) => !row.busy).map((row) => [row.id, row.seriesId, row.cls])).toEqual([
      [B1, null, ''],
      ['b2', 's1', 'os-occurrence'],
      ['b3', 's1', 'os-pending os-occurrence'],
    ]);
  });

  it('gives each event what the user may do with it; without update its bar is read-only', () => {
    const data = timeline();
    data.bookings = [booking(), booking({ id: 'b2', status: 'requested' }), booking({ id: 'b3' })];
    data.allowed = { [B1]: ['update', 'delete', 'cancel'], b2: ['approve'] };
    const events = toSchedulerData(data).events.filter((row) => !row.busy);
    expect(events.map((row) => [row.id, row.allowed, row.readOnly, row.draggable, row.resizable])).toEqual([
      [B1, ['update', 'delete', 'cancel'], false, true, true],
      ['b2', ['approve'], true, false, false],
      ['b3', [], true, false, false], // the server lists every booking it shows: one it left out allows nothing
    ]);
  });

  it('passes on what the user may do in the workspace', () => {
    const data = timeline();
    expect(toSchedulerData(data).actions).toEqual(['book', 'admin']);
    data.actions = [];
    expect(toSchedulerData(data).actions).toEqual([]);
  });

  it('shows requested and confirmed bookings, and no others', () => {
    const statuses = ['requested', 'confirmed', 'declined', 'cancelled'] as const;
    expect(statuses.map((status) => isShown(status))).toEqual([true, true, false, false]);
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

  it('turns private blocks into read-only events with their label (M3 spec §4.7)', () => {
    const data = timeline();
    const start = '2026-12-14T13:00:00Z';
    const end = '2026-12-14T15:00:00Z';
    data.private_bookings = [
      { id: P1, resources: [{ resource_id: R3, amount: null }], start, end, label: 'Absent' },
      { id: P2, resources: [{ resource_id: R4, amount: 25 }], start, end, label: '' },
    ];
    const { events, assignments } = toSchedulerData(data, { privateName: 'Private' });
    expect(events.find((row) => row.id === P1)).toEqual({
      id: P1,
      name: 'Absent',
      label: 'Absent',
      startDate: new Date(start),
      endDate: new Date(end),
      draggable: false,
      resizable: false,
      readOnly: true,
      cls: 'os-private',
      busy: false,
      kind: 'private',
    });
    expect(events.find((row) => row.id === P2)).toMatchObject({ name: 'Private', label: '' }); // the UI's word
    expect(assignments.filter((row) => row.eventId === P1 || row.eventId === P2)).toEqual([
      { id: `${P1}:${R3}`, eventId: P1, resourceId: R3, amount: null },
      { id: `${P2}:${R4}`, eventId: P2, resourceId: R4, amount: 25 },
    ]);
  });

  it('turns other workspaces’ bookings into read-only events named by their type and workspace', () => {
    const data = timeline();
    const resources = [
      { resource_id: R3, amount: null },
      { resource_id: OUTSIDE, amount: null }, // not a row of this tree
    ];
    data.others = [
      booking({ id: O1, workspace_id: OTHER_WS, booking_type_id: OTHER_TYPE, resources, status: 'requested' }),
    ];
    data.other_booking_types = [{ id: OTHER_TYPE, workspace_id: OTHER_WS, name: 'Training', color: '#123456' }];
    data.other_workspaces = [{ id: OTHER_WS, name: 'Teaching' }];
    const { events, assignments } = toSchedulerData(data);
    const event = events.find((row) => row.id === O1);
    expect(event).toMatchObject({
      name: 'Training',
      eventColor: '#123456',
      kind: 'other',
      workspaceName: 'Teaching',
      status: 'requested',
      description: 'Calibration',
      readOnly: true,
      draggable: false,
      resizable: false,
      busy: false,
      cls: 'os-other os-pending',
    });
    expect(event).not.toHaveProperty('allowed'); // the user does nothing with it here
    expect(assignments.filter((row) => row.eventId === O1)).toEqual([
      { id: `${O1}:${R3}`, eventId: O1, resourceId: R3, amount: null },
    ]);
  });

  it('marks another workspace’s tentative booking tentative, not only hatched (review 357)', () => {
    const data = timeline();
    data.others = [
      booking({
        id: O1,
        workspace_id: OTHER_WS,
        booking_type_id: OTHER_TYPE,
        resources: [{ resource_id: R3, amount: null }],
        tentative: true,
      }),
    ];
    data.other_booking_types = [{ id: OTHER_TYPE, workspace_id: OTHER_WS, name: 'Training', color: '#123456' }];
    data.other_workspaces = [{ id: OTHER_WS, name: 'Teaching' }];
    expect(toSchedulerData(data).events.find((row) => row.id === O1)).toMatchObject({
      tentative: true,
      cls: 'os-other os-tentative',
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

describe('display zones and ranges', () => {
  function berlin() {
    const data = timeline();
    data.workspace.time_zone = 'Europe/Berlin';
    data.bookings = [booking({ start: '2026-12-14T08:00:00Z', end: '2026-12-14T10:00:00Z' })];
    return data;
  }

  it('shows every time as the display zone’s wall clock, the workspace’s by default', () => {
    const shownIn = (zone?: string) => {
      const { events } = toSchedulerData(berlin(), zone ? { zone } : {});
      const event = events.find((row) => row.id === B1);
      const busy = events.find((row) => row.id === 'busy:0');
      return [event?.startDate, event?.endDate, busy?.startDate];
    };
    expect(shownIn()).toEqual([new Date(2026, 11, 14, 9), new Date(2026, 11, 14, 11), new Date(2026, 11, 14, 9)]);
    expect(shownIn('Asia/Kolkata')).toEqual([
      new Date(2026, 11, 14, 13, 30),
      new Date(2026, 11, 14, 15, 30),
      new Date(2026, 11, 14, 13, 30),
    ]);
  });

  it('gives each resource row its calendar’s non-working time and the blocked periods over it', () => {
    const data = berlin();
    // Microscope 1 has a calendar of its own, Microscope 2 its type's; Ana and Ben (under Ana) have none.
    data.resources = data.resources.map((resource) => {
      if (resource.id === R1) return { ...resource, calendar_id: 'cal-own' };
      if (resource.id === R2) return { ...resource, resource_type_id: 'type-with-hours' };
      return resource;
    });
    data.resource_types = [resourceType('type-with-hours', 'cal-type'), resourceType(DEVICE)];
    data.non_working = [
      { calendar_id: 'cal-own', start: '2026-12-14T17:00:00Z', end: '2026-12-15T07:00:00Z', kind: 'off', name: '' },
      {
        calendar_id: 'cal-type',
        start: '2026-12-24T23:00:00Z',
        end: '2026-12-25T23:00:00Z',
        kind: 'holiday',
        name: 'Christmas Day',
      },
      { calendar_id: 'cal-unused', start: '2026-12-14T00:00:00Z', end: '2026-12-15T00:00:00Z', kind: 'off', name: '' },
    ];
    data.blocked_periods = [
      blockedPeriod({
        id: 'bp-ana',
        name: 'Inventory',
        node_ids: ['n-r3'],
        start: '2026-12-16T08:00:00Z',
        end: '2026-12-16T12:00:00Z',
      }),
      blockedPeriod({ id: 'bp-all', name: 'Closing' }),
      blockedPeriod({ id: 'bp-gone', name: 'Old group', node_ids: ['n-deleted'] }),
    ];
    const off = { start: new Date(2026, 11, 14, 18), end: new Date(2026, 11, 15, 8), kind: 'off', name: '' };
    const christmas = {
      start: new Date(2026, 11, 25),
      end: new Date(2026, 11, 26),
      kind: 'holiday',
      name: 'Christmas Day',
    };
    const inventory = {
      start: new Date(2026, 11, 16, 9),
      end: new Date(2026, 11, 16, 13),
      kind: 'blocked',
      name: 'Inventory',
    };
    const closing = { start: new Date(2026, 11, 21), end: new Date(2026, 11, 23), kind: 'blocked', name: 'Closing' };
    expect(toSchedulerData(data).ranges).toEqual({
      [R1]: [off, closing],
      [R2]: [christmas, closing],
      [R3]: [inventory, closing],
      [R4]: [inventory, closing],
    });
    expect(toSchedulerData(data).ranges).not.toHaveProperty(GROUP);
  });
});

describe('the stage a request waits at (M8 spec §3.5)', () => {
  it('rides on its bar, for the tooltip and the menu', () => {
    const rows = bookingRows(booking({ status: 'requested', approval_stage: 'lead' }), undefined, []);
    expect(rows.event.approvalStage).toBe('lead');
    expect(bookingRows(booking(), undefined, []).event.approvalStage).toBeNull();
  });
});
