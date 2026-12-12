// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { emit, type OsCalendarEventMap, type OsListEventMap } from '../src/events';

describe('emit', () => {
  it('dispatches a CustomEvent that leaves the shadow root and bubbles to the document', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const inner = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('span'));
    const seen: CustomEvent[] = [];
    document.addEventListener('os-booking-deleted', (event) => seen.push(event as CustomEvent));

    const event = emit(inner, 'os-booking-deleted', { id: 'b1' });

    expect(event).toBeInstanceOf(CustomEvent);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.detail).toEqual({ id: 'b1' });
    expect(seen[0]?.bubbles).toBe(true);
    expect(seen[0]?.composed).toBe(true);
    host.remove();
  });

  it('carries the problem and its message for rejections and errors', () => {
    const target = document.createElement('div');
    const problem = { status: 409, title: 'Conflict', code: 'booking.conflict', detail: 'x', params: {} };
    let detail: unknown;
    target.addEventListener('os-booking-rejected', (event) => {
      detail = (event as CustomEvent).detail;
    });
    emit(target, 'os-booking-rejected', { problem, message: 'Microscope is already booked.' });
    expect(detail).toEqual({ problem, message: 'Microscope is already booked.' });
  });

  it('tells the page about the view and the filter (M5 spec §13)', () => {
    const target = document.createElement('div');
    const seen: unknown[] = [];
    target.addEventListener('os-view-change', (event) => seen.push((event as CustomEvent).detail));
    target.addEventListener('os-filter-change', (event) => seen.push((event as CustomEvent).detail));
    const start = new Date('2027-01-11T00:00:00Z');
    const end = new Date('2027-01-18T00:00:00Z');
    const visibleStart = new Date('2027-01-13T00:00:00Z');
    const visibleEnd = new Date('2027-01-21T00:00:00Z');
    emit(target, 'os-view-change', {
      view: 'week',
      date: '2027-01-11',
      start,
      end,
      visibleStart,
      visibleEnd,
      groupBy: 'department',
      utilization: 'percent',
    });
    emit(target, 'os-filter-change', { filter: { mine: true } });
    expect(seen).toEqual([
      {
        view: 'week',
        date: '2027-01-11',
        start,
        end,
        visibleStart,
        visibleEnd,
        groupBy: 'department',
        utilization: 'percent',
      },
      { filter: { mine: true } },
    ]);
  });

  it('tells the page the list’s window, without a grouping (M5 spec §12, Decision 12)', () => {
    const target = document.createElement('div');
    const seen: unknown[] = [];
    target.addEventListener('os-view-change', (event) => seen.push((event as CustomEvent).detail));
    const start = new Date(2027, 0, 1);
    const end = new Date(2027, 1, 1);
    const detail: OsListEventMap['os-view-change'] = { view: 'list', date: '2027-01-01', start, end };
    emit(target, 'os-view-change', detail);
    expect(seen).toEqual([{ view: 'list', date: '2027-01-01', start, end }]);
  });

  it('tells the page the calendar’s view, and the resources the user picked (M5 spec §11, Decision 4)', () => {
    const target = document.createElement('div');
    const seen: unknown[] = [];
    target.addEventListener('os-view-change', (event) => seen.push((event as CustomEvent).detail));
    target.addEventListener('os-resources-change', (event) => seen.push((event as CustomEvent).detail));
    const start = new Date(2027, 0, 1);
    const end = new Date(2027, 1, 1);
    const view: OsCalendarEventMap['os-view-change'] = {
      view: 'agenda',
      date: '2027-01-12',
      start,
      end,
      visibleStart: start,
      visibleEnd: end,
    };
    emit(target, 'os-view-change', view);
    emit(target, 'os-resources-change', { resources: ['r1', 'r2'] });
    expect(seen).toEqual([view, { resources: ['r1', 'r2'] }]);
  });
});
