import { describe, expect, it } from 'vitest';
import { storedDraft } from '../src/form/draft';
import type { Repeat } from '../src/form/repeat';
import { changesSchedule, seriesInput, seriesPatch, storedSeriesDraft } from '../src/form/series';
import { R1, R2, series, TYPE } from './fixtures';

const WEEKLY: Repeat = { kind: 'weekly', interval: 1, days: ['TU'], end: { count: 4 } };

describe('a new series (M5 spec §7.2)', () => {
  it('is the booking’s input with the rule and what to do about collisions', () => {
    const draft = { ...storedDraft(series()), bookedFor: 'bob', confirm: true };
    expect(seriesInput(draft, WEEKLY, 'skip')).toEqual({
      booking_type_id: TYPE,
      start: '2027-05-04T07:00:00.000Z',
      end: '2027-05-04T09:00:00.000Z',
      resources: [
        { resource_id: R1, amount: null },
        { resource_id: R2, amount: 50 },
      ],
      description: 'Calibration',
      booked_for: 'bob',
      status: 'confirmed',
      rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=TU',
      on_conflict: 'skip',
    });
  });

  it('leaves out private fields the user can’t see, as a booking does', () => {
    const draft = { ...storedDraft(series()), fields: { note: 'Hi', reason: 'Secret' } };
    expect(seriesInput(draft, WEEKLY, 'fail', new Set(['reason'])).fields).toEqual({ note: 'Hi' });
  });

  it('needs a repeat', () => {
    expect(() => seriesInput(storedDraft(series()), { kind: 'none' }, 'fail')).toThrow();
  });
});

describe('changing a series (M5 spec §7.3)', () => {
  const stored = series({ fields: { note: 'Old' }, booked_for: 'bob' });
  const base = storedSeriesDraft(stored);

  it('starts from the template: the first occurrence’s times, its resources, fields and description', () => {
    expect(base).toMatchObject({
      bookingTypeId: TYPE,
      start: new Date('2027-05-04T07:00:00Z'),
      end: new Date('2027-05-04T09:00:00Z'),
      fields: { note: 'Old' },
      description: 'Calibration',
      confirm: false,
    });
  });

  it('sends only what changed, and always what to do about collisions', () => {
    expect(seriesPatch(base, WEEKLY, stored, WEEKLY, 'fail')).toEqual({ on_conflict: 'fail' });
    expect(seriesPatch({ ...base, description: 'New' }, WEEKLY, stored, WEEKLY, 'skip')).toEqual({
      description: 'New',
      on_conflict: 'skip',
    });
    expect(
      seriesPatch({ ...base, resources: [{ resourceId: R1, amount: null }] }, WEEKLY, stored, WEEKLY, 'fail'),
    ).toEqual({ resources: [{ resource_id: R1, amount: null }], on_conflict: 'fail' });
    expect(seriesPatch({ ...base, fields: { note: 'New' } }, WEEKLY, stored, WEEKLY, 'fail')).toEqual({
      fields: { note: 'New' },
      on_conflict: 'fail',
    });
  });

  it('sends the rule only when the choice gives another rule', () => {
    const asText: Repeat = { kind: 'rule', text: 'byday=tu;count=4;freq=weekly' };
    expect(seriesPatch(base, asText, stored, WEEKLY, 'fail')).toEqual({ on_conflict: 'fail' });
    const twice: Repeat = { ...WEEKLY, days: ['TU', 'TH'] };
    expect(seriesPatch(base, twice, stored, WEEKLY, 'fail')).toEqual({
      rule: 'FREQ=WEEKLY;COUNT=4;BYDAY=TU,TH',
      on_conflict: 'fail',
    });
    expect(seriesPatch(base, { kind: 'none' }, stored, WEEKLY, 'fail')).toEqual({ on_conflict: 'fail' });
  });

  it('sends new times, never a type or a status, and no hidden private field', () => {
    const later = { ...base, start: new Date('2027-05-04T08:00:00Z'), end: new Date('2027-05-04T10:00:00Z') };
    expect(seriesPatch({ ...later, confirm: true }, WEEKLY, stored, WEEKLY, 'fail')).toEqual({
      start: '2027-05-04T08:00:00.000Z',
      end: '2027-05-04T10:00:00.000Z',
      on_conflict: 'fail',
    });
    const hidden = new Set(['reason']);
    const withPrivate = series({ fields: { note: 'Old', reason: 'Secret' } });
    const draft = { ...storedSeriesDraft(withPrivate), fields: { note: 'New' } };
    expect(seriesPatch(draft, WEEKLY, withPrivate, WEEKLY, 'fail', hidden)).toEqual({
      fields: { note: 'New' },
      on_conflict: 'fail',
    });
  });

  it('tells a schedule change from a template change', () => {
    expect(changesSchedule({ description: 'New', on_conflict: 'fail' })).toBe(false);
    for (const key of ['rule', 'start', 'end', 'time_zone'] as const) {
      expect(changesSchedule({ [key]: 'x', on_conflict: 'fail' })).toBe(true);
    }
  });
});
