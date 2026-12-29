/** The times of Equipment's pages with a plan, Rooms and All bookings: their periods, and what a drawing books. */
import { describe, expect, it } from 'vitest';
import {
  drawnTimes,
  followed,
  movedBy,
  type PlanView,
  periodRange,
  periodTitle,
  roundedIn,
} from '../src/products/equipment/plan-times';

const BERLIN = 'Europe/Berlin';
const VIEWS = ['day', 'week', 'month'] as const;

describe('a period', () => {
  it('is named as its language names a day, a week and a month', () => {
    expect(periodTitle('day', '2027-03-15', 'en')).toBe('Monday, March 15, 2027');
    expect(periodTitle('week', '2027-03-17', 'en')).toMatch(/^Mar 14\s*–\s*20, 2027$/);
    expect(periodTitle('week', '2027-03-17', 'de')).toMatch(/^15\.\s*–\s*21\. März 2027$/);
    expect(periodTitle('month', '2027-03-31', 'en')).toBe('March 2027');
    expect(periodTitle('day', '2027-03-15', 'en', true)).toBe('Mon, Mar 15, 2027');
    expect(periodTitle('day', '2027-12-15', 'de', true)).toMatch(/^Mi\., 15\. Dez\. 2027$/);
    expect(periodTitle('month', '2027-03-01', 'de')).toBe('März 2027');
  });

  it('reaches from its first day to the day after its last in the zone, over a clock change too', () => {
    const range = (...asked: Parameters<typeof periodRange>) => {
      const { start, end } = periodRange(...asked);
      return [start.toISOString(), end.toISOString()];
    };
    expect(range('day', '2027-03-28', 'en', BERLIN)).toEqual(['2027-03-27T23:00:00.000Z', '2027-03-28T22:00:00.000Z']);
    expect(range('week', '2027-03-24', 'en', BERLIN)).toEqual(['2027-03-20T23:00:00.000Z', '2027-03-27T23:00:00.000Z']);
    expect(range('week', '2027-03-24', 'de', BERLIN)).toEqual(['2027-03-21T23:00:00.000Z', '2027-03-28T22:00:00.000Z']);
    expect(range('month', '2027-12-31', 'de', BERLIN)).toEqual([
      '2027-11-30T23:00:00.000Z',
      '2027-12-31T23:00:00.000Z',
    ]);
  });

  it('moves to the period before or after: a week to its first day, a month to its first', () => {
    const moved = (view: PlanView, day: string, tag = 'en') =>
      [-1, 1].map((way) => movedBy(view, day, way as 1 | -1, tag));
    expect(moved('day', '2027-03-01')).toEqual(['2027-02-28', '2027-03-02']);
    expect(moved('day', '2027-12-31')).toEqual(['2027-12-30', '2028-01-01']);
    // A Wednesday: a week that opened seven days on had its first days off the screen.
    expect(moved('week', '2027-03-03')).toEqual(['2027-02-21', '2027-03-07']);
    expect(moved('week', '2027-03-03', 'de')).toEqual(['2027-02-22', '2027-03-08']);
    expect(moved('week', '2027-02-28')).toEqual(['2027-02-21', '2027-03-07']); // a Sunday: the first of its own
    expect(moved('month', '2027-01-31')).toEqual(['2026-12-01', '2027-02-01']);
  });
});

describe('a drawing', () => {
  const at = (time: string) => new Date(`2027-03-22T${time}Z`);

  it('starts and ends on the category’s steps in the zone: the start down, the end up', () => {
    expect(drawnTimes(at('09:07:00'), at('10:50:00'), BERLIN, 30)).toEqual({
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T11:00:00.000Z',
    });
    expect(roundedIn('2027-03-22T22:59:30.000Z', BERLIN, 15, 'up')).toBe('2027-03-22T23:00:00.000Z');
  });

  it('is an hour where it is only an instant, a double click', () => {
    expect(drawnTimes(at('09:07:00'), at('09:07:00'), BERLIN, 15)).toEqual({
      start: '2027-03-22T09:00:00.000Z',
      end: '2027-03-22T10:00:00.000Z',
    });
  });
});

describe('what a plan’s own move makes of the address', () => {
  /** A day of March in Berlin, all of it on screen unless told otherwise. */
  const moved = (view: string, date: string, from: number, to: number) => {
    const midnight = (day: number) => new Date(Date.UTC(2027, 2, day - 1, 23));
    const [start, end] = [midnight(from), midnight(to)];
    return { view, date, start, end, visibleStart: start, visibleEnd: end };
  };
  const week = { view: 'week', date: '2027-03-17' } as const;

  it('is the day it stands at, and the view only when that is another one', () => {
    expect(followed(week, moved('week', '2027-03-22', 22, 29), VIEWS, null)).toEqual({ date: '2027-03-22' });
    expect(followed(week, moved('month', '2027-03-22', 1, 32), VIEWS, null)).toEqual({
      view: 'month',
      date: '2027-03-22',
    });
  });

  it('is nothing where nothing changed, or the page has no such view', () => {
    expect(followed(week, moved('week', '2027-03-17', 15, 22), VIEWS, null)).toBeNull();
    expect(followed(week, moved('year', '2027-01-01', 1, 32), VIEWS, null)).toBeNull();
  });

  it('is nothing on a timeline that still has the day asked for on screen; its first day, once it has not', () => {
    expect(followed(week, moved('week', '2027-03-15', 15, 22), VIEWS, BERLIN)).toBeNull();
    const scrolled = { ...moved('week', '2027-03-18', 15, 22), visibleStart: new Date('2027-03-17T23:00:00Z') };
    expect(followed(week, scrolled, VIEWS, BERLIN)).toEqual({ date: '2027-03-18' });
  });
});
