/**
 * A calendar's working weeks (part H1 plan, Task 5, decision 8): week patterns, the first "Always" (the library needs
 * exactly one without a date), each later one from a required date; seven days of intervals, added and removed, and
 * "Copy Monday to Tuesday–Friday". An end of 00:00 means midnight: it's sent as `24:00`, and a stored `24:00` shows as
 * 00:00 (a time field can't show 24:00). Controls are named by the body's paths (`weeks.1.from`,
 * `weeks.0.days.mon.2.end`), and each day is a field (`weeks.0.days.mon`), so the server's errors land at them.
 */
import { useState } from 'react';
import type { WeekPatternIn } from '../api/types';
import { useI18n } from '../i18n/provider';
import { Field, FieldGroup } from '../ui/field';
import { formProblem } from './refusal';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Day = (typeof DAYS)[number];

/** An end as the library takes it: midnight (`00:00`) is the day's end, `24:00`. */
export function hoursIn(end: string): string {
  return end === '00:00' ? '24:00' : end;
}

/** An end as a time field shows it: the library's `24:00` is `00:00`. */
export function hoursOut(end: string): string {
  return end === '24:00' ? '00:00' : end;
}

const NINE_TO_FIVE = { start: '09:00', end: '17:00' };

/** The working week a new calendar starts with: Monday to Friday, 9 to 5. */
export const OFFICE_WEEK: WeekPatternIn = {
  from: null,
  days: { mon: [NINE_TO_FIVE], tue: [NINE_TO_FIVE], wed: [NINE_TO_FIVE], thu: [NINE_TO_FIVE], fri: [NINE_TO_FIVE] },
};

/** A day's name in the UI's language (2024-01-01 was a Monday). */
export function dayName(tag: string, index: number): string {
  return new Intl.DateTimeFormat(tag, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, 1 + index));
}

/**
 * The base pattern (no date) first, the others in their order: the library takes a pattern by its date, not its place,
 * and keeps them as sent, so one made through the API may hold the base anywhere (review I6).
 */
export function baseFirst<T extends { from?: string | null }>(weeks: readonly T[]): T[] {
  return [...weeks.filter((week) => !week.from), ...weeks.filter((week) => week.from)];
}

/** Weeks as the library compares them: in date order, no empty day, ends as the library writes them. */
export function normalWeeks(weeks: readonly WeekPatternIn[]): WeekPatternIn[] {
  const inOrder = [...weeks].sort((a, b) => (a.from ?? '').localeCompare(b.from ?? ''));
  return inOrder.map((week) => {
    const days: NonNullable<WeekPatternIn['days']> = {};
    for (const day of DAYS) {
      const hours = week.days?.[day] ?? [];
      if (hours.length > 0) days[day] = hours.map((item) => ({ start: item.start, end: hoursIn(item.end) }));
    }
    return { from: week.from ?? null, days };
  });
}

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The patterns a `WeekEditor` named `name` holds; a later pattern without its date is refused at it. */
export function weeksOf(data: FormData, name: string): WeekPatternIn[] {
  const weeks: WeekPatternIn[] = [];
  const refused: { path: string[]; code: string }[] = [];
  for (let index = 0; data.has(`${name}.${index}.pattern`); index += 1) {
    const from = index === 0 ? null : text(data, `${name}.${index}.from`) || null;
    if (index > 0 && from === null)
      refused.push({ path: [name, String(index), 'from'], code: 'app.calendars.fromRequired' });
    const days: NonNullable<WeekPatternIn['days']> = {};
    for (const day of DAYS) {
      const hours: { start: string; end: string }[] = [];
      for (let at = 0; data.has(`${name}.${index}.days.${day}.${at}.start`); at += 1) {
        const prefix = `${name}.${index}.days.${day}.${at}`;
        hours.push({ start: text(data, `${prefix}.start`), end: hoursIn(text(data, `${prefix}.end`)) });
      }
      if (hours.length > 0) days[day] = hours;
    }
    weeks.push({ from, days });
  }
  if (refused.length > 0) throw formProblem(refused);
  return weeks;
}

interface Interval {
  id: number;
  start: string;
  end: string;
}

interface Pattern {
  id: number;
  from: string;
  days: Record<Day, Interval[]>;
}

let next = 0;
function fresh(): number {
  next += 1;
  return next;
}

function patternOf(week: WeekPatternIn): Pattern {
  const days = Object.fromEntries(
    DAYS.map((day) => [
      day,
      (week.days?.[day] ?? []).map((item) => ({ id: fresh(), start: item.start, end: hoursOut(item.end) })),
    ]),
  ) as Record<Day, Interval[]>;
  return { id: fresh(), from: week.from ?? '', days };
}

export function WeekEditor(props: { name: string; defaultValue: readonly WeekPatternIn[] }) {
  const { t, tag } = useI18n();
  const [patterns, setPatterns] = useState<Pattern[]>(() =>
    baseFirst(props.defaultValue.length > 0 ? props.defaultValue : [OFFICE_WEEK]).map(patternOf),
  );

  const change = (id: number, update: (pattern: Pattern) => Pattern) =>
    setPatterns((current) => current.map((pattern) => (pattern.id === id ? update(pattern) : pattern)));
  const changeDay = (id: number, day: Day, update: (hours: Interval[]) => Interval[]) =>
    change(id, (pattern) => ({ ...pattern, days: { ...pattern.days, [day]: update(pattern.days[day]) } }));

  return (
    <div className="week-editor">
      {patterns.map((pattern, index) => {
        const at = `${props.name}.${index}`;
        return (
          <fieldset key={pattern.id} className="week-pattern">
            <legend>{index === 0 ? t('app.calendars.always') : t('app.calendars.fromDate')}</legend>
            <input type="hidden" name={`${at}.pattern`} value="1" />
            {index > 0 && (
              <Field
                name={`${at}.from`}
                label={t('app.calendars.from')}
                type="date"
                required
                value={pattern.from}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  change(pattern.id, (item) => ({ ...item, from: value }));
                }}
              />
            )}
            <div className="week-days">
              {DAYS.map((day, dayIndex) => (
                <FieldGroup key={day} name={`${at}.days.${day}`} legend={dayName(tag, dayIndex)} className="week-day">
                  {pattern.days[day].length === 0 && <p className="field-hint">{t('app.calendars.dayOff')}</p>}
                  {pattern.days[day].map((interval, position) => (
                    <div key={interval.id} className="week-hours">
                      <Field
                        name={`${at}.days.${day}.${position}.start`}
                        label={t('app.calendars.start')}
                        type="time"
                        required
                        value={interval.start}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          changeDay(pattern.id, day, (hours) =>
                            hours.map((item) => (item.id === interval.id ? { ...item, start: value } : item)),
                          );
                        }}
                      />
                      <Field
                        name={`${at}.days.${day}.${position}.end`}
                        label={t('app.calendars.end')}
                        type="time"
                        required
                        value={interval.end}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          changeDay(pattern.id, day, (hours) =>
                            hours.map((item) => (item.id === interval.id ? { ...item, end: value } : item)),
                          );
                        }}
                      />
                      <button
                        type="button"
                        className="button"
                        onClick={() =>
                          changeDay(pattern.id, day, (hours) => hours.filter((item) => item.id !== interval.id))
                        }
                      >
                        {t('app.calendars.removeHours')}
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="button"
                    onClick={() => changeDay(pattern.id, day, (hours) => [...hours, { id: fresh(), ...NINE_TO_FIVE }])}
                  >
                    {t('app.calendars.addHours')}
                  </button>
                </FieldGroup>
              ))}
            </div>
            <div className="admin-toolbar">
              <button
                type="button"
                className="button"
                onClick={() =>
                  change(pattern.id, (item) => {
                    const days = { ...item.days };
                    for (const day of ['tue', 'wed', 'thu', 'fri'] as const) {
                      days[day] = item.days.mon.map((interval) => ({ ...interval, id: fresh() }));
                    }
                    return { ...item, days };
                  })
                }
              >
                {t('app.calendars.copyMonday')}
              </button>
              {index > 0 && (
                <button
                  type="button"
                  className="button"
                  onClick={() => setPatterns((current) => current.filter((item) => item.id !== pattern.id))}
                >
                  {t('app.calendars.removePattern')}
                </button>
              )}
            </div>
          </fieldset>
        );
      })}
      <button
        type="button"
        className="button"
        onClick={() => setPatterns((current) => [...current, patternOf({ from: null, days: OFFICE_WEEK.days })])}
      >
        {t('app.calendars.addPattern')}
      </button>
    </div>
  );
}
