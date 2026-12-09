import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api/client';
import { createTranslator } from '../src/i18n';
import { TimelineController } from '../src/timeline/controller';
import { handoverOffered, handoverState, overdueTails } from '../src/timeline/handover';
import { bookingRows } from '../src/timeline/mapping';
import { groupLeft, leftApplies, peakLevel, unitsLeft, utilizationLeft } from '../src/timeline/utilization';
import { B1, booking, fakeFetch, jsonResponse, R1, R2, timeline, WS } from './fixtures';

const END = '2026-12-14T11:00:00Z';
const BEFORE = new Date('2026-12-14T10:00:00Z');
const AFTER = new Date('2026-12-15T10:00:00Z');
const OUT = { checked_out_at: '2026-12-14T08:55:00Z', checked_out_by: 'bob' };

describe('handoverOffered (final review I5)', () => {
  const now = new Date('2027-01-18T08:00:00Z');
  it('offers Check out from a day before the start, by the client’s clock, and Return always', () => {
    expect(handoverOffered('check_out', '2027-01-19T08:00:00Z', now)).toBe(true);
    expect(handoverOffered('check_out', '2027-01-19T08:00:01Z', now)).toBe(false);
    expect(handoverOffered('check_out', new Date('2027-01-10T08:00:00Z'), now)).toBe(true);
    expect(handoverOffered('return', '2027-02-01T08:00:00Z', now)).toBe(true);
  });
});

describe('peakLevel (final review I3)', () => {
  it('colours a cell by the most out at once against the capacity, never by the day’s average', () => {
    expect([peakLevel(5, 5), peakLevel(1, 5), peakLevel(4, 5), peakLevel(6, 5)]).toEqual([
      'full',
      'calm',
      'calm',
      'over',
    ]);
  });
});

describe('handoverState', () => {
  it('reads none, checked out, overdue past the end and returned', () => {
    expect(handoverState(booking(), AFTER)).toBe('none');
    expect(handoverState(booking(OUT), BEFORE)).toBe('checked_out');
    expect(handoverState(booking(OUT), new Date(END))).toBe('overdue');
    expect(handoverState(booking(OUT), AFTER)).toBe('overdue');
    expect(handoverState(booking({ ...OUT, returned_at: '2026-12-15T09:00:00Z' }), AFTER)).toBe('returned');
  });

  it('draws one tail per resource row of an overdue loan, from its end to now', () => {
    const loans = [booking({ ...OUT }), booking({ id: 'other', end: '2026-12-16T00:00:00Z', ...OUT })];
    expect(overdueTails(loans, AFTER)).toEqual([
      { bookingId: B1, resourceId: R1, start: new Date(END), end: AFTER },
      { bookingId: B1, resourceId: R2, start: new Date(END), end: AFTER },
    ]);
    expect(overdueTails([booking()], AFTER)).toEqual([]);
  });

  it('marks a loan os-checked-out, and os-overdue once past its end', () => {
    expect(bookingRows(booking(OUT), undefined, [], undefined, BEFORE).event).toMatchObject({
      cls: 'os-checked-out',
      handover: 'checked_out',
    });
    expect(bookingRows(booking(OUT), undefined, [], undefined, AFTER).event).toMatchObject({
      cls: 'os-checked-out os-overdue',
      handover: 'overdue',
    });
    const plain = bookingRows(booking(), undefined, [], undefined, AFTER).event;
    expect(plain.cls).toBe('');
    expect('handover' in plain).toBe(false);
    const back = bookingRows(booking({ ...OUT, returned_at: END }), undefined, [], undefined, AFTER).event;
    expect([back.cls, back.handover]).toEqual(['', 'returned']);
  });
});

describe('TimelineController handover', () => {
  async function loaded(answer: () => Response) {
    const server = fakeFetch((request) => (request.url.includes('/timeline') ? jsonResponse(timeline()) : answer()));
    const client = createApiClient({ baseUrl: 'https://example.test/scheduler/', fetch: server.fetch });
    const controller = new TimelineController({ client, workspaceId: WS, timeZone: 'UTC' });
    await controller.load(new Date('2026-12-14T00:00:00Z'), new Date('2026-12-15T00:00:00Z'));
    return { controller, requests: server.requests };
  }

  it('checks out with If-Match and a body only when it says something', async () => {
    const { controller, requests } = await loaded(() => jsonResponse(booking({ ...OUT, version: 4 })));
    expect(await controller.checkOut(B1)).toMatchObject({ ok: true, shown: true, booking: { version: 4 } });
    expect(new URL(requests[1]?.url ?? '').pathname).toBe(`/scheduler/v1/bookings/${B1}/check-out`);
    expect(requests[1]?.headers.get('if-match')).toBe('"3"');
    expect(await requests[1]?.text()).toBe('');
    expect(controller.known(B1)).toMatchObject({ version: 4, checked_out_by: 'bob' });
    await controller.checkOut(B1, { comment: ' Charger too ', at: new Date('2026-12-14T08:55:00Z') });
    expect(await requests[2]?.json()).toEqual({ comment: 'Charger too', at: '2026-12-14T08:55:00.000Z' });
    expect(requests[2]?.headers.get('if-match')).toBe('"4"');
  });

  it('returns, with release only when asked', async () => {
    const { controller, requests } = await loaded(() => jsonResponse(booking({ ...OUT, returned_at: END })));
    await controller.returnBooking(B1);
    expect(new URL(requests[1]?.url ?? '').pathname).toBe(`/scheduler/v1/bookings/${B1}/return`);
    expect(await requests[1]?.text()).toBe('');
    await controller.returnBooking(B1, { release: true });
    expect(await requests[2]?.json()).toEqual({ release: true });
  });

  it('lists the bookings it knows, with the answer of a handover', async () => {
    const { controller } = await loaded(() => jsonResponse(booking({ ...OUT, version: 4 })));
    expect(controller.knownBookings().map((known) => known.id)).toEqual([B1]);
    await controller.checkOut(B1);
    expect(controller.knownBookings()).toMatchObject([{ id: B1, checked_out_by: 'bob' }]);
  });

  it('offers Return after a check-out and neither after a return, without a reread (final review I8)', async () => {
    let answer = booking({ ...OUT, version: 4 });
    const { controller } = await loaded(() => jsonResponse(answer));
    controller.rowsFor(booking()); // whatever the load said
    await controller.checkOut(B1);
    const afterOut = controller.rowsFor(controller.known(B1) ?? booking()).event.allowed ?? [];
    expect([afterOut.includes('return'), afterOut.includes('check_out')]).toEqual([true, false]);
    answer = booking({ ...OUT, returned_at: END, version: 5 });
    await controller.returnBooking(B1);
    const afterReturn = controller.rowsFor(controller.known(B1) ?? booking()).event.allowed ?? [];
    expect([afterReturn.includes('return'), afterReturn.includes('check_out')]).toEqual([false, false]);
  });

  it('passes a refusal on as a problem', async () => {
    const refusal = { type: 'about:blank', title: 'Conflict', status: 409, code: 'handover.state', params: {} };
    const { controller } = await loaded(() => jsonResponse(refusal, 409));
    expect(await controller.checkOut(B1)).toMatchObject({ ok: false, problem: { code: 'handover.state' } });
  });
});

describe('units left', () => {
  const t = createTranslator('en');

  it('applies to whole capacities in units, not to time or shares', () => {
    expect(leftApplies(5, 'units')).toBe(true);
    expect(leftApplies(10, 'seats')).toBe(true);
    expect(leftApplies(5, null)).toBe(true);
    expect(leftApplies(100, '%')).toBe(false);
    expect(leftApplies(8, 'h/day')).toBe(false);
    expect(leftApplies(8, 'hours')).toBe(false);
    expect(leftApplies(8, 'Stunden')).toBe(false);
    expect(leftApplies(2.5, 'units')).toBe(false);
    expect(leftApplies(0, 'units')).toBe(false);
  });

  it('is the capacity less the peak, never below zero; null without a peak', () => {
    expect(unitsLeft(5, { peak: 2 })).toBe(3);
    expect(unitsLeft(5, { peak: 7 })).toBe(0);
    expect(unitsLeft(5, { peak: null })).toBeNull();
    expect(unitsLeft(5, {})).toBeNull();
  });

  it('sums a group over the members that have a peak', () => {
    const value = (peak: number | null) => ({
      state: 'working' as const,
      present: 8,
      available: 8,
      booked: 0,
      ratio: 0,
      peak,
    });
    expect(
      groupLeft([
        { capacity: 5, values: [value(2), value(null)] },
        { capacity: 3, values: [value(3), value(null)] },
      ]),
    ).toEqual([{ left: 3, capacity: 8 }, null]);
  });

  it('writes "3 of 5" in English and "3 von 5" in German', () => {
    expect(utilizationLeft(t, 3, 5)).toBe('3 of 5');
    expect(utilizationLeft(createTranslator('de'), 3, 5)).toBe('3 von 5');
  });
});
