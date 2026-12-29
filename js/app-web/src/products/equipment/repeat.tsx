/**
 * A booking of Equipment & rooms that repeats (M10 spec §6.3): "Repeat" and "Until" in the booking form, for a time
 * within one day; the rule they stand for, as the library's form writes it; and what the server's dry run says of all
 * its times: how many there are, and which of them can't be booked, by reason.
 *
 * - "Until" begins eight weeks on, and follows the day until the person picks one. It goes no further than the item may
 *   be booked ahead (its own limit, else its category's), nor than its last day, nor than a series may go; the server
 *   still decides. Where not even the next day can be booked, `repeatEnds` is null and nothing repeats.
 * - What the server would leave out unsaid is said at "Repeat": "Every weekday" from a weekend begins on the Monday
 *   after (`firstTime`), and "Every month" from the 31st skips the months without one.
 * - The dry run asks to leave out what isn't possible (`skip`), so its answer tells all of it at once.
 */

import Box from '@mui/material/Box';
import type { Problem, RejectedOccurrence, SeriesWrite, Translator } from '@open-scheduler/core';
import { dateFormat, naiveMs, type Repeat, repeatProblem, ruleText, WEEKDAYS } from '@open-scheduler/core';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { splitDuration } from '../../admin/duration';
import { previousDay } from '../../admin/zoned';
import { useI18n } from '../../i18n/provider';
import { DayField } from '../../ui/day-field';
import { SelectField } from '../../ui/field';
import type { DryRun } from '../parts/use-check';
import { instantOf, localOf } from '../times';
import type { EquipmentCategory } from './data';

dayjs.extend(utc);

export const CHOICES = ['none', 'daily', 'weekdays', 'weekly', 'fortnightly', 'monthly'] as const;
export type RepeatChoice = (typeof CHOICES)[number];

const DAY = 'YYYY-MM-DD';
const FIRST_WEEKS = 8;
/** What a series may be at most (the server's limits): 500 times, within three years. */
const MOST_DAYS: Partial<Record<RepeatChoice, number>> = { daily: 499, weekdays: 699 };
const MOST_YEARS = 3;
/** How many days a line names before it says how many more there are. */
const SHOWN_DAYS = 8;

const dayAfter = (day: string, amount: number, unit: 'days' | 'weeks' | 'years') =>
  dayjs.utc(day).add(amount, unit).format(DAY);

/** The last day in `zone` on which a booking at `time` may start, as the item may be booked ahead; null: no limit. */
function lastAhead(category: EquipmentCategory, item: string, time: string, zone: string, now: number): string | null {
  const own = category.ahead.filter((limit) => limit.items.includes(item));
  const limits = own.length > 0 ? own : category.ahead.filter((limit) => limit.items.length === 0);
  const days = limits.flatMap(({ max }) => {
    const length = max === null ? null : splitDuration(max);
    if (!length) return []; // no limit, or one in no single unit: the dry run says it
    const [day = '', clock = ''] = dayjs
      .utc(naiveMs(now, zone))
      .add(length.amount, length.unit)
      .format(`${DAY} HH:mm`)
      .split(' ');
    return [time <= clock ? day : previousDay(day)];
  });
  return days.sort()[0] ?? null;
}

export interface Span {
  start: string;
  end: string;
}

/** The first time a choice books, from the time picked: on a weekend "Every weekday" begins on the Monday after. */
export function firstTime(choice: RepeatChoice, span: Span, zone: string): Span {
  const weekday = dayjs.utc(localOf(span.start, zone).day).day();
  const days = choice !== 'weekdays' ? 0 : weekday === 6 ? 2 : weekday === 0 ? 1 : 0;
  if (days === 0) return span;
  const later = (instant: string) => {
    const { day, time } = localOf(instant, zone);
    return instantOf(dayAfter(day, days, 'days'), time, zone);
  };
  return { start: later(span.start), end: later(span.end) };
}

/** Whether `until` is past a month that hasn't the day of the month of `day`: "Every month" leaves it out. */
function skipsMonths(day: string, until: string): boolean {
  let month = dayjs.utc(day).startOf('month');
  // Two years hold every length a month has, but for a leap year's February.
  for (let count = 0; count < 24 && month.endOf('month').format(DAY) <= until; count += 1) {
    if (month.daysInMonth() < Number(day.slice(8))) return true;
    month = month.add(1, 'month');
  }
  return false;
}

/**
 * "Until" as it begins, and the last day it may be; null when `picked` can't repeat so. The choices that aren't null
 * are those to offer.
 */
export function repeatEnds(
  choice: RepeatChoice,
  picked: Span,
  of: {
    category: EquipmentCategory;
    item: { id: string; activeUntil?: string | null };
    zone: string;
    now: number;
  },
): { first: string; last: string } | null {
  const span = firstTime(choice, picked, of.zone);
  const { day, time } = localOf(span.start, of.zone);
  const over = localOf(new Date(Date.parse(span.end) - 1).toISOString(), of.zone).day;
  if (over > day) return null;
  const days = MOST_DAYS[choice];
  const most = days === undefined ? dayAfter(day, MOST_YEARS, 'years') : dayAfter(day, days, 'days');
  const ahead = lastAhead(of.category, of.item.id, time, of.zone, of.now);
  const [last = most] = [most, ahead ?? most, of.item.activeUntil ?? most].sort();
  if (last <= day) return null;
  const [first = last] = [dayAfter(day, FIRST_WEEKS, 'weeks'), last].sort();
  return { first, last };
}

/** The library's repeat for a choice, of a booking that starts on `day` (a day in Equipment's zone). */
export function repeatFor(choice: RepeatChoice, day: string, until: string): Repeat {
  const end = { until };
  const weekday = WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7] ?? 'MO';
  switch (choice) {
    case 'none':
      return { kind: 'none' };
    case 'daily':
      return { kind: 'daily', interval: 1, end };
    case 'weekdays':
      return { kind: 'weekly', interval: 1, days: WEEKDAYS.slice(0, 5), end };
    case 'weekly':
      return { kind: 'weekly', interval: 1, days: [weekday], end };
    case 'fortnightly':
      return { kind: 'weekly', interval: 2, days: [weekday], end };
    case 'monthly':
      return { kind: 'monthly', day: Number(day.slice(8)), end };
  }
}

/** The rule of a choice for a series that starts at `start`, and what is wrong with "Until" (a code), if anything. */
export function repeatRule(choice: RepeatChoice, start: string, until: string, zone: string) {
  const repeat = repeatFor(choice, localOf(start, zone).day, until);
  const wrong = until === '' ? 'app.equipment.repeat.untilNeeded' : repeatProblem(repeat, new Date(start), zone);
  return { rule: ruleText(repeat), wrong };
}

export function RepeatFields(props: {
  /** Those that can be chosen. */
  choices: readonly RepeatChoice[];
  choice: RepeatChoice;
  onChoice(choice: RepeatChoice): void;
  until: string;
  /** The last day "Until" may be. */
  last: string;
  /** The day picked for the first time, and the day it is on. */
  picked: string;
  from: string;
  error: string | undefined;
  onUntil(until: string): void;
}) {
  const { t, tag } = useI18n();
  const { choice, picked, from, until } = props;
  const hint =
    from !== picked
      ? t('app.equipment.repeat.fromMonday', {
          day: dateFormat(tag, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(
            new Date(`${from}T00:00:00Z`),
          ),
        })
      : choice === 'monthly' && skipsMonths(from, until)
        ? t('app.equipment.repeat.skipsMonths', { day: Number(from.slice(8)) })
        : undefined;
  return (
    // Under each other on a phone: side by side, its own list would cut the longest choice.
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(12rem, 100%), 1fr))',
        alignItems: 'start',
        gap: '18px 12px',
      }}
    >
      <SelectField
        name="repeat"
        label={t('app.equipment.repeat.label')}
        {...(hint ? { hint } : {})}
        options={props.choices.map((value) => ({ value, label: t(`app.equipment.repeat.${value}`) }))}
        value={choice}
        onChange={(value) => props.onChoice(value as RepeatChoice)}
      />
      {choice !== 'none' && (
        <DayField
          name="until"
          label={t('app.equipment.repeat.until')}
          required
          min={from}
          max={props.last}
          value={until}
          error={props.error && t(props.error)}
          onChange={props.onUntil}
        />
      )}
    </Box>
  );
}

/**
 * The days of `starts` in `zone`, each month named once: "Jan 12, 19, 26, Feb 2"; "12., 19., 26. Jan., 2. Feb." where
 * the day comes first. With the year when they lie a year apart.
 */
export function daysText(starts: readonly string[], zone: string, tag: string): string {
  const [first = '', last = first] = [starts[0], starts.at(-1)];
  const far = localOf(last, zone).day >= dayAfter(localOf(first, zone).day, 48, 'weeks');
  const format = dateFormat(tag, {
    timeZone: zone,
    month: 'short',
    day: 'numeric',
    ...(far ? { year: 'numeric' } : {}),
  });
  const months = new Map<string, Intl.DateTimeFormatPart[][]>();
  for (const start of starts) {
    const month = localOf(start, zone).day.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), format.formatToParts(new Date(start))]);
  }
  const text = (parts: readonly Intl.DateTimeFormatPart[]) => parts.map((part) => part.value).join('');
  return [...months.values()]
    .map((days) => {
      const [parts = []] = days;
      const at = parts.findIndex((part) => part.type === 'day');
      const numbers = days.map((each) => each[at]?.value ?? '');
      if (parts.findIndex((part) => part.type === 'month') < at) {
        return text(parts.slice(0, at)) + numbers.join(', ') + text(parts.slice(at + 1));
      }
      const dot = /^\S*/.exec(parts[at + 1]?.value ?? '')?.[0] ?? '';
      return [...numbers.slice(0, -1).map((number) => number + dot), text(days.at(-1) ?? [])].join(', ');
    })
    .join(', ');
}

/** What says of a time that it's taken, and that it's closed then: said in short words, whatever the times are. */
const TAKEN = new Set(['booking.conflict', 'booking.over_capacity', 'booking.overlap', 'products.out_of_service_then']);
const CLOSED = new Set(['booking.outside_working_time', 'booking.blocked']);

type Items = readonly { code: string; params?: Record<string, unknown> | null }[];
const itemsOf = ({ problem }: RejectedOccurrence): Items => (problem.errors?.length ? problem.errors : [problem]);

/** The days of `times`: the first `SHOWN_DAYS`, and how many more there are. */
export function shownDays(
  times: readonly { start: string }[],
  { t, tag, zone }: { t: Translator['t']; tag: string; zone: string },
): string {
  const starts = times.map((time) => time.start);
  const dates = daysText(starts.slice(0, SHOWN_DAYS), zone, tag);
  const more = starts.length - SHOWN_DAYS;
  return more > 0 ? t('app.equipment.repeat.more', { dates, count: more }) : dates;
}

/** The codes of why no time of a series is possible; none when some are, or it was refused as a whole. */
export function refusedCodes(problem: Problem | null): string[] {
  return (problem?.occurrences ?? []).flatMap((one) => itemsOf(one).map((item) => item.code));
}

export interface Line {
  text: string;
  kind: 'info' | 'warning' | 'error';
}

/** The refused times by reason, a line each; `total`: how many times there are. */
function refusedLines(
  refused: readonly RejectedOccurrence[],
  total: number,
  { t, tag, zone }: { t: Translator['t']; tag: string; zone: string },
): Line[] {
  const groups = new Map<string, RejectedOccurrence[]>();
  for (const one of refused) {
    const codes = itemsOf(one).map((item) => item.code);
    const why = codes.some((code) => TAKEN.has(code))
      ? 'taken'
      : codes.some((code) => CLOSED.has(code))
        ? 'closed'
        : codes.join(' ');
    groups.set(why, [...(groups.get(why) ?? []), one]);
  }
  return [...groups].map(([why, times]) => {
    const count = times.length;
    const [first] = times;
    const reason =
      why === 'taken' || why === 'closed' || !first
        ? ''
        : itemsOf(first)
            .map((item) => t(item.code, item.params ?? {}))
            .join(' ');
    if (count === total) {
      const code = why === 'taken' ? 'noneFree' : why === 'closed' ? 'noneOpen' : 'nonePossible';
      return { text: t(`app.equipment.repeat.${code}`, { total, reason }), kind: 'error' as const };
    }
    const dates = shownDays(times, { t, tag, zone });
    const code = why === 'taken' ? 'notFree' : why === 'closed' ? 'closed' : 'notPossible';
    return { text: t(`app.equipment.repeat.${code}`, { count, total, dates, reason }), kind: 'warning' as const };
  });
}

/** What a check says of a series, in lines; `free`: every one of its times is, with nothing else to say. */
export function seriesLines(
  check: DryRun<SeriesWrite>,
  i18n: { t: Translator['t']; translator: Translator; tag: string; zone: string },
): { lines: Line[]; free: string | null } {
  const { t, translator, tag, zone } = i18n;
  const { answer, problem } = check;
  if (problem) {
    const none = problem.occurrences ?? [];
    if (none.length > 0) return { lines: refusedLines(none, none.length, i18n), free: null };
    const texts = translator.formatProblem(problem).split('\n');
    return { lines: texts.map((text) => ({ text, kind: 'error' })), free: null };
  }
  if (!answer) return { lines: [], free: null };
  const { bookings, skipped } = answer;
  const count = bookings.length;
  const lines = refusedLines(skipped, count + skipped.length, i18n);
  const waits = bookings.some((booking) => booking.status === 'requested');
  const last = dateFormat(tag, { timeZone: zone, dateStyle: 'medium' }).format(new Date(bookings.at(-1)?.start ?? 0));
  if (waits && lines.length === 0) lines.push({ text: t('app.equipment.repeat.times', { count, last }), kind: 'info' });
  if (waits) lines.push({ text: t('app.equipment.book.approval'), kind: 'info' });
  // Said once, however many of the times it's about.
  const warnings = new Set(bookings.flatMap((each) => (each.warnings ?? []).map((one) => t(one.code, one.params))));
  for (const text of warnings) lines.push({ text, kind: 'warning' });
  return { lines, free: lines.length === 0 ? t('app.equipment.repeat.allFree', { count, last }) : null };
}
