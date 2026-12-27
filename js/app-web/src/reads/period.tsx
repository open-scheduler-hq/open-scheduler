/**
 * The period a report is about: whole days, both included, chosen by name ("Last month") or by day, with the instants
 * they read in a workspace's zone. The products' reports share the fields; each has its own choices and words.
 */
import { dateFormat } from '@open-scheduler/core';
import { dayStart, nextDay } from '../admin/zoned';
import { useI18n } from '../i18n/provider';
import { type PageQuery, withChosen } from '../routing/dialog-address';
import { DayField } from '../ui/day-field';
import { SelectField } from '../ui/field';

/** The periods with a name. */
export type PeriodChoice = 'lastMonth' | 'thisMonth' | 'thisQuarter' | 'thisYear' | 'lastQuarter' | 'lastYear';
/** The choice of two days instead of a name. */
const CUSTOM = 'custom';

/** The core reads at most this many days at a time. */
export const MAX_DAYS = 400;
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A period of whole days, both included (`YYYY-MM-DD`). */
export interface Period {
  first: string;
  last: string;
}

/** `day` of `month` (1–12; 0 is the year before's December, a day 0 the month before's last) of `year`. */
const dayOf = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);

/** The days of `choice` when it is `today`: this month, quarter and year until today, the last ones whole. */
export function periodOf(choice: PeriodChoice, today: string): Period {
  const [year = 0, month = 1] = today.split('-').map(Number);
  const quarter = month - ((month - 1) % 3);
  switch (choice) {
    case 'lastMonth':
      return { first: dayOf(year, month - 1, 1), last: dayOf(year, month, 0) };
    case 'thisMonth':
      return { first: dayOf(year, month, 1), last: today };
    case 'thisQuarter':
      return { first: dayOf(year, quarter, 1), last: today };
    case 'thisYear':
      return { first: dayOf(year, 1, 1), last: today };
    case 'lastQuarter':
      return { first: dayOf(year, quarter - 3, 1), last: dayOf(year, quarter, 0) };
    case 'lastYear':
      return { first: dayOf(year - 1, 1, 1), last: dayOf(year - 1, 12, 31) };
  }
}

/** Whether `value` is a day a report can have, with one after it: an address can say anything. */
function isDay(value: string): boolean {
  if (!DAY.test(value) || value < '1000' || value >= '9999-12-31') return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

export type Bounds = { from: string; to: string } | { field: 'first' | 'last'; code: string };

/** The instants a period reads, from its first day's start to the start of the day after its last, in `zone`. */
export function boundsOf(period: Period, zone: string): Bounds {
  if (!isDay(period.first)) return { field: 'first', code: 'dayNeeded' };
  if (!isDay(period.last)) return { field: 'last', code: 'dayNeeded' };
  if (period.last < period.first) return { field: 'last', code: 'lastBeforeFirst' };
  const from = dayStart(period.first, zone);
  const to = dayStart(nextDay(period.last), zone);
  // As the core counts it: a clock change inside makes 400 days an hour longer or shorter.
  if (Date.parse(to) - Date.parse(from) > MAX_DAYS * DAY_MS) return { field: 'last', code: 'tooLong' };
  return { from, to };
}

/** What a report's person has chosen. */
interface ChosenPeriod<Choice extends string> {
  choices: readonly Choice[];
  choice: Choice | typeof CUSTOM;
  /** Null until it is known what day it is. */
  period: Period | null;
  /** What `period` reads, or why it can't be read. */
  bounds: Bounds | null;
  choose(choice: Choice | typeof CUSTOM): void;
  /** One of the two days of `CUSTOM`. */
  setDay(which: keyof Period, day: string): void;
}

/**
 * A report's period, which its page's address keeps: `?period=lastYear`, or `?period=custom&first=…&last=…`. It starts
 * with the first of `choices`, which the address doesn't say; `days` gives a choice's days when it is `today`.
 */
export function useChosenPeriod<Choice extends string>(props: {
  address: PageQuery;
  choices: readonly Choice[];
  days(choice: Choice, today: string): Period;
  today: string | null;
  zone: string;
}): ChosenPeriod<Choice> {
  const { choices, today } = props;
  const [query, write] = props.address;
  const asked = query.get('period');
  const named = choices.find((item) => item === asked) ?? (choices[0] as Choice);
  const choice = asked === CUSTOM ? CUSTOM : named;
  const dayOfQuery = (which: keyof Period) => {
    const day = query.get(which) ?? '';
    return isDay(day) ? day : '';
  };
  const custom = { first: dayOfQuery('first'), last: dayOfQuery('last') };
  const period = choice === CUSTOM ? custom : today ? props.days(named, today) : null;
  return {
    choices,
    choice,
    period,
    bounds: period ? boundsOf(period, props.zone) : null,
    choose(next) {
      // Other dates start at the period chosen before.
      const days = next === CUSTOM ? period : null;
      const said = { period: next === choices[0] ? '' : next, first: days?.first, last: days?.last };
      write((now) => withChosen(now, said));
    },
    setDay: (which, day) => write((now) => withChosen(now, { [which]: day })),
  };
}

/** The period's fields; their words are under `words` (`<words>.period`, `.lastMonth`, `.dayNeeded`, …). */
export function ReportPeriodFields<Choice extends string>(props: { chosen: ChosenPeriod<Choice>; words: string }) {
  const { t, tag } = useI18n();
  const { choice, period, bounds, choose, setDay } = props.chosen;
  const said = (code: string, params?: Record<string, unknown>) => t(`${props.words}.${code}`, params);
  const choices = [...props.chosen.choices, CUSTOM];
  const span =
    choice !== CUSTOM && period
      ? dateFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(
          new Date(`${period.first}T00:00:00Z`),
          new Date(`${period.last}T00:00:00Z`),
        )
      : undefined;
  const refusal = (field: 'first' | 'last') =>
    bounds && 'field' in bounds && bounds.field === field ? said(bounds.code, { days: MAX_DAYS }) : undefined;
  return (
    <>
      <SelectField
        name="period"
        label={said('period')}
        hint={span}
        options={choices.map((value) => ({ value, label: said(value) }))}
        value={choice}
        onChange={(value) => {
          const next = value === CUSTOM ? CUSTOM : props.chosen.choices.find((item) => item === value);
          if (next) choose(next);
        }}
      />
      {choice === CUSTOM && period && (
        <>
          <DayField
            name="first"
            label={said('first')}
            value={period.first}
            error={refusal('first')}
            onChange={(value) => setDay('first', value)}
          />
          <DayField
            name="last"
            label={said('last')}
            value={period.last}
            error={refusal('last')}
            onChange={(value) => setDay('last', value)}
          />
        </>
      )}
    </>
  );
}
