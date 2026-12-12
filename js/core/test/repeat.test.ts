import { describe, expect, it } from 'vitest';
import {
  firstUntil,
  followStart,
  type Repeat,
  type RepeatEnd,
  repeatOf,
  repeatProblem,
  ruleText,
  sameRepeat,
  startRepeat,
  WEEKDAYS,
  type Weekday,
} from '../src/form/repeat';

// Tuesday 2027-05-04, 09:00 in Berlin.
const START = new Date('2027-05-04T07:00:00Z');
const BERLIN = 'Europe/Berlin';

describe('the repeat choices as a rule (M5 spec §7.2)', () => {
  it('writes each choice in the server’s canonical form', () => {
    expect(ruleText({ kind: 'none' })).toBeNull();
    expect(ruleText({ kind: 'daily', interval: 2, end: { count: 5 } })).toBe('FREQ=DAILY;COUNT=5;INTERVAL=2');
    expect(ruleText({ kind: 'daily', interval: 1, end: { count: 5 } })).toBe('FREQ=DAILY;COUNT=5');
    expect(ruleText({ kind: 'weekly', interval: 1, days: ['TH', 'TU'], end: { until: '2027-06-30' } })).toBe(
      'FREQ=WEEKLY;UNTIL=20270630;BYDAY=TU,TH',
    );
    expect(ruleText({ kind: 'weekly', interval: 3, days: ['MO'], end: { count: 4 } })).toBe(
      'FREQ=WEEKLY;COUNT=4;INTERVAL=3;BYDAY=MO',
    );
    expect(ruleText({ kind: 'monthly', day: 31, end: { count: 12 } })).toBe('FREQ=MONTHLY;COUNT=12;BYMONTHDAY=31');
    expect(ruleText({ kind: 'rule', text: 'FREQ=YEARLY;COUNT=3' })).toBe('FREQ=YEARLY;COUNT=3');
  });

  it('reads a rule back as its choice, in any case and order', () => {
    expect(repeatOf('FREQ=DAILY;COUNT=5;INTERVAL=2', START, BERLIN)).toEqual({
      kind: 'daily',
      interval: 2,
      end: { count: 5 },
    });
    expect(repeatOf('freq=weekly;byday=tu;count=6', START, BERLIN)).toEqual({
      kind: 'weekly',
      interval: 1,
      days: ['TU'],
      end: { count: 6 },
    });
    expect(repeatOf('COUNT=6;FREQ=WEEKLY;BYDAY=TH,TU;WKST=MO', START, BERLIN)).toEqual({
      kind: 'weekly',
      interval: 1,
      days: ['TU', 'TH'],
      end: { count: 6 },
    });
    expect(repeatOf('FREQ=WEEKLY;UNTIL=20270630;BYDAY=TU', START, BERLIN)).toMatchObject({
      end: { until: '2027-06-30' },
    });
    expect(repeatOf('FREQ=MONTHLY;COUNT=12;BYMONTHDAY=31', START, BERLIN)).toEqual({
      kind: 'monthly',
      day: 31,
      end: { count: 12 },
    });
  });

  it('fills in the start’s weekday or day, in the series’ zone, where the rule leaves it out', () => {
    // Monday 23:30 UTC is Tuesday in Berlin and Monday in New York.
    const lateMonday = new Date('2027-05-03T23:30:00Z');
    expect(repeatOf('FREQ=WEEKLY;COUNT=6', lateMonday, BERLIN)).toMatchObject({ days: ['TU'] });
    expect(repeatOf('FREQ=WEEKLY;COUNT=6', lateMonday, 'America/New_York')).toMatchObject({ days: ['MO'] });
    expect(repeatOf('FREQ=MONTHLY;COUNT=2', new Date('2027-05-31T22:30:00Z'), BERLIN)).toMatchObject({ day: 1 });
  });

  it('keeps a rule the choices can’t say as its text, unchanged', () => {
    for (const text of [
      'FREQ=YEARLY;COUNT=3',
      'FREQ=MONTHLY;COUNT=3;INTERVAL=2;BYMONTHDAY=1',
      'FREQ=WEEKLY;COUNT=3;BYDAY=1MO',
      'FREQ=MONTHLY;COUNT=3;BYDAY=MO;BYSETPOS=1',
      'FREQ=DAILY;COUNT=3;BYDAY=MO',
      'FREQ=DAILY;COUNT=3;BYMONTH=1',
      'FREQ=WEEKLY;COUNT=3;WKST=SU',
      'FREQ=MONTHLY;COUNT=3;BYMONTHDAY=-1',
      'FREQ=MONTHLY;COUNT=3;BYMONTHDAY=1,15',
      'FREQ=DAILY',
      'FREQ=DAILY;COUNT=2;UNTIL=20270630',
      'FREQ=DAILY;COUNT=0',
      'not a rule',
    ]) {
      expect(repeatOf(text, START, BERLIN)).toEqual({ kind: 'rule', text });
    }
  });

  it('reads every rule it writes as the same choice', () => {
    const ends: RepeatEnd[] = [{ count: 3 }, { until: '2027-12-31' }];
    const daySets: Weekday[][] = [['MO'], ['TU', 'FR'], ['MO', 'WE', 'SU']];
    const choices: Repeat[] = [];
    for (const end of ends) {
      for (const interval of [1, 2, 3]) {
        choices.push({ kind: 'daily', interval, end });
        for (const days of daySets) choices.push({ kind: 'weekly', interval, days, end });
      }
      for (const day of [1, 15, 31]) choices.push({ kind: 'monthly', day, end });
    }
    for (const choice of choices) {
      const text = ruleText(choice);
      expect(text).not.toBeNull();
      expect(repeatOf(text ?? '', START, BERLIN)).toEqual(choice);
    }
  });

  it('tells whether two choices give the same rule', () => {
    const weekly: Repeat = { kind: 'weekly', interval: 1, days: ['TU'], end: { count: 6 } };
    expect(sameRepeat(weekly, { kind: 'rule', text: 'count=6;byday=TU;freq=WEEKLY' })).toBe(true);
    expect(sameRepeat(weekly, { ...weekly, end: { count: 7 } })).toBe(false);
    expect(sameRepeat({ kind: 'none' }, { kind: 'none' })).toBe(true);
    expect(sameRepeat({ kind: 'none' }, weekly)).toBe(false);
    expect(
      sameRepeat({ kind: 'rule', text: 'FREQ=YEARLY;COUNT=3' }, { kind: 'rule', text: 'COUNT=3;FREQ=YEARLY' }),
    ).toBe(true);
  });

  it('starts a new choice from the start: every 1, its weekday or day, 10 times', () => {
    expect(startRepeat('daily', START, BERLIN)).toEqual({ kind: 'daily', interval: 1, end: { count: 10 } });
    expect(startRepeat('weekly', START, BERLIN)).toEqual({
      kind: 'weekly',
      interval: 1,
      days: ['TU'],
      end: { count: 10 },
    });
    expect(startRepeat('monthly', START, BERLIN)).toEqual({ kind: 'monthly', day: 4, end: { count: 10 } });
    expect(startRepeat('rule', START, BERLIN)).toEqual({ kind: 'rule', text: 'FREQ=WEEKLY;COUNT=10;BYDAY=TU' });
    expect(WEEKDAYS).toEqual(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
  });

  it('moves the weekday or day the start gave to the start’s new one, and keeps one the user picked', () => {
    const thursday = new Date('2027-05-06T07:00:00Z'); // the 6th
    const end = { count: 10 };
    const weekly = (days: Weekday[]): Repeat => ({ kind: 'weekly', interval: 1, days, end });
    expect(followStart(weekly(['TU']), START, thursday, BERLIN)).toEqual(weekly(['TH']));
    expect(followStart(weekly(['MO']), START, thursday, BERLIN)).toEqual(weekly(['MO']));
    expect(followStart(weekly(['TU', 'FR']), START, thursday, BERLIN)).toEqual(weekly(['TU', 'FR']));
    expect(followStart({ kind: 'monthly', day: 4, end }, START, thursday, BERLIN)).toEqual({
      kind: 'monthly',
      day: 6,
      end,
    });
    expect(followStart({ kind: 'monthly', day: 15, end }, START, thursday, BERLIN)).toEqual({
      kind: 'monthly',
      day: 15,
      end,
    });
    const daily: Repeat = { kind: 'daily', interval: 2, end };
    expect(followStart(daily, START, thursday, BERLIN)).toBe(daily);
  });

  it('says what’s wrong with a choice before the server is asked', () => {
    const end = { count: 3 };
    expect(repeatProblem({ kind: 'none' }, START, BERLIN)).toBeUndefined();
    expect(repeatProblem({ kind: 'daily', interval: 1, end }, START, BERLIN)).toBeUndefined();
    expect(repeatProblem({ kind: 'daily', interval: 0, end }, START, BERLIN)).toBe('ui.form.repeat_interval');
    expect(repeatProblem({ kind: 'daily', interval: 1.5, end }, START, BERLIN)).toBe('ui.form.repeat_interval');
    expect(repeatProblem({ kind: 'daily', interval: 1, end: { count: 0 } }, START, BERLIN)).toBe(
      'ui.form.repeat_count',
    );
    expect(repeatProblem({ kind: 'weekly', interval: 1, days: [], end }, START, BERLIN)).toBe('ui.form.repeat_days');
    expect(repeatProblem({ kind: 'monthly', day: 32, end }, START, BERLIN)).toBe('ui.form.repeat_day');
    expect(repeatProblem({ kind: 'daily', interval: 1, end: { until: '2027-05-03' } }, START, BERLIN)).toBe(
      'ui.form.repeat_until',
    );
    expect(repeatProblem({ kind: 'daily', interval: 1, end: { until: '2027-05-04' } }, START, BERLIN)).toBeUndefined();
    expect(repeatProblem({ kind: 'rule', text: '' }, START, BERLIN)).toBe('ui.form.repeat_rule_empty');
  });
});

// Run under four process zones (test:zones): the days are the series' zone's, whatever the browser's (review C1).
describe('the start’s day, in the series’ zone whatever the browser’s', () => {
  const tuesdayMidnight = new Date('2027-10-11T22:00:00Z'); // Tuesday 12 October, 00:00 in Berlin
  const fridayMidnight = new Date('2027-10-14T22:00:00Z'); // Friday 15 October, 00:00 in Berlin
  const tuesdayEvening = new Date('2027-03-10T01:00:00Z'); // Tuesday 9 March, 20:00 in New York

  it('ticks the weekday and picks the day of the month the start has there', () => {
    expect(startRepeat('weekly', tuesdayMidnight, 'Europe/Berlin')).toMatchObject({ days: ['TU'] });
    expect(startRepeat('weekly', tuesdayEvening, 'America/New_York')).toMatchObject({ days: ['TU'] });
    expect(startRepeat('monthly', fridayMidnight, 'Europe/Berlin')).toMatchObject({ day: 15 });
    expect(repeatOf('FREQ=WEEKLY;COUNT=3', tuesdayMidnight, 'Europe/Berlin')).toMatchObject({ days: ['TU'] });
    expect(repeatOf('FREQ=MONTHLY;COUNT=3', fridayMidnight, 'Europe/Berlin')).toMatchObject({ day: 15 });
  });

  it('refuses an end date before the start’s day, and takes the start’s day itself', () => {
    const repeat = (until: string): Repeat => ({ kind: 'daily', interval: 1, end: { until } });
    expect(repeatProblem(repeat('2027-10-11'), tuesdayMidnight, 'Europe/Berlin')).toBe('ui.form.repeat_until');
    expect(repeatProblem(repeat('2027-10-12'), tuesdayMidnight, 'Europe/Berlin')).toBeUndefined();
    expect(repeatProblem(repeat('2027-03-08'), tuesdayEvening, 'America/New_York')).toBe('ui.form.repeat_until');
    expect(repeatProblem(repeat('2027-03-09'), tuesdayEvening, 'America/New_York')).toBeUndefined();
  });

  it('starts an end date four weeks after the start’s day', () => {
    expect(firstUntil(tuesdayMidnight, 'Europe/Berlin')).toBe('2027-11-09');
    expect(firstUntil(tuesdayEvening, 'America/New_York')).toBe('2027-04-06'); // across the clock change
  });
});
